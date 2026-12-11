/**
 * Local loopback Gemini REST HTTP server (`127.0.0.1:0`) for `./provider`.
 * Each active bridged `(provider, model)` route receives an unguessable
 * `/r/<routeToken>` prefix and matching `x-goog-api-key` token, eliminating
 * cross-session bleed and delegating inference directly to DSH `ctx.llm.stream`.
 *
 * @module host/provider/loopback-server
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { describeError, openLoopbackServer } from '../mcp/loopback-server.js';
import { getOptionalService } from '../service-lookup.js';
import { createGeminiStreamState, dshChunkToGeminiPayloads, estimateCountTokens, geminiRequestToDshOptions, isBackgroundTitleRequest, toGeminiErrorEnvelope, } from './gemini-translator.js';
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const MAX_REPLAY_ENTRIES_PER_ROUTE = 64;
const HEADERS_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 120_000;
const KEEP_ALIVE_TIMEOUT_MS = 5_000;
function constantTimeTokenMatch(actual, expected) {
    if (!actual)
        return false;
    const actualDigest = createHash('sha256').update(actual, 'utf8').digest();
    const expectedDigest = createHash('sha256').update(expected, 'utf8').digest();
    return timingSafeEqual(actualDigest, expectedDigest);
}
function readBoundedBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let total = 0;
        req.on('data', (chunk) => {
            total += chunk.length;
            if (total > MAX_BODY_BYTES) {
                reject(new Error('Request body exceeds 32 MiB limit'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        req.on('error', reject);
    });
}
function sendJsonError(res, status, message, sseStarted = false) {
    if (res.headersSent) {
        if (sseStarted && !res.writableEnded) {
            res.write(`data: ${JSON.stringify(toGeminiErrorEnvelope(status, message))}\n\n`);
        }
        if (!res.writableEnded)
            res.end();
        return;
    }
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(toGeminiErrorEnvelope(status, message)));
}
function extractFailureStatus(failure) {
    const rec = failure && typeof failure === 'object' ? failure : {};
    const rawStatus = typeof rec.status === 'number'
        ? rec.status
        : typeof rec.statusCode === 'number'
            ? rec.statusCode
            : undefined;
    const message = typeof rec.message === 'string' && rec.message.trim().length > 0
        ? rec.message
        : failure instanceof Error
            ? failure.message
            : String(failure || 'Upstream DSH model error');
    if (rawStatus !== undefined && rawStatus >= 400 && rawStatus <= 599) {
        return { status: rawStatus, message };
    }
    // Fail fast with 400 on non-retryable client/validation errors so `agy` does not spin in retry loops.
    const retryable = rec.retryable === true;
    return { status: retryable ? 503 : 400, message };
}
function rememberReplay(cache, toolCallIds, reasoningBlocks, replayState) {
    if (toolCallIds.length === 0)
        return;
    if (reasoningBlocks.length === 0 && replayState === undefined)
        return;
    const entry = {
        reasoningBlocks,
        ...(replayState !== undefined ? { replayState } : {}),
    };
    for (const id of toolCallIds) {
        if (cache.size >= MAX_REPLAY_ENTRIES_PER_ROUTE) {
            const oldest = cache.keys().next().value;
            if (oldest !== undefined)
                cache.delete(oldest);
        }
        cache.set(id, entry);
    }
}
export class GeminiLoopbackServer {
    ctx;
    live;
    startPromise;
    generation = 0;
    routes = new Map();
    constructor(ctx) {
        this.ctx = ctx;
    }
    async start() {
        if (this.live)
            return this.live.port;
        if (this.startPromise)
            return this.startPromise;
        const gen = this.generation;
        const opening = openLoopbackServer({
            onRequest: (req, res) => {
                void this.handleRequest(req, res).catch((err) => {
                    this.ctx.logger?.warn?.(`dsh-agy-acp/provider: unhandled request error: ${describeError(err)}`);
                    if (!res.writableEnded)
                        sendJsonError(res, 500, 'Internal bridge error');
                });
            },
            log: (msg) => this.ctx.logger?.debug?.(msg),
            label: 'provider-bridge',
            headersTimeoutMs: HEADERS_TIMEOUT_MS,
            requestTimeoutMs: REQUEST_TIMEOUT_MS,
            keepAliveTimeoutMs: KEEP_ALIVE_TIMEOUT_MS,
        })
            .then(async (opened) => {
            if (this.generation !== gen) {
                await opened.close();
                throw new Error('dsh-agy-acp/provider: loopback server closed during startup');
            }
            this.live = opened;
            return opened.port;
        })
            .finally(() => {
            if (this.startPromise === opening)
                this.startPromise = undefined;
        });
        this.startPromise = opening;
        return opening;
    }
    async registerRoute(initialTarget) {
        const port = await this.start();
        const routeToken = randomBytes(24).toString('hex');
        this.routes.set(routeToken, {
            target: initialTarget,
            replayByToolCallId: new Map(),
        });
        return {
            routeToken,
            baseUrl: `http://127.0.0.1:${port}/r/${routeToken}`,
            updateTarget: (next) => {
                const state = this.routes.get(routeToken);
                if (state)
                    state.target = next;
            },
            release: () => {
                this.routes.delete(routeToken);
            },
        };
    }
    async dispose() {
        this.generation += 1;
        this.routes.clear();
        const pending = this.startPromise;
        if (pending)
            await pending.catch(() => { });
        const live = this.live;
        this.live = undefined;
        if (live)
            await live.close();
    }
    createImageResolver() {
        const attachment = getOptionalService(this.ctx, 'attachment');
        if (!attachment || typeof attachment.saveImages !== 'function')
            return undefined;
        return async (bytes, mimeType) => {
            try {
                const saved = await attachment.saveImages([{ bytes, mediaType: mimeType }]);
                return saved[0] ?? null;
            }
            catch {
                return null;
            }
        };
    }
    async handleRequest(req, res) {
        let url;
        try {
            url = new URL(req.url ?? '/', 'http://127.0.0.1');
        }
        catch {
            return sendJsonError(res, 400, 'Malformed request URL');
        }
        const match = url.pathname.match(/^\/r\/([a-f0-9]+)(\/.*)$/);
        if (!match)
            return sendJsonError(res, 404, 'Unknown bridge route');
        const [, routeToken, subPath] = match;
        const routeState = this.routes.get(routeToken);
        if (!routeState)
            return sendJsonError(res, 404, 'Bridge route expired');
        const target = routeState.target;
        const headerKey = typeof req.headers['x-goog-api-key'] === 'string' ? req.headers['x-goog-api-key'] : undefined;
        const queryKey = url.searchParams.get('key') ?? undefined;
        if (!constantTimeTokenMatch(headerKey, routeToken) && !constantTimeTokenMatch(queryKey, routeToken)) {
            return sendJsonError(res, 403, 'Invalid bridge route key');
        }
        if (req.method === 'GET' && (subPath === '/v1beta/models' || subPath === '/v1/models' || subPath === '/models')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
                models: [{
                        name: `models/${target.model}`,
                        displayName: target.model,
                        supportedGenerationMethods: ['generateContent', 'streamGenerateContent', 'countTokens'],
                    }],
            }));
            return;
        }
        if (req.method !== 'POST')
            return sendJsonError(res, 405, 'Method not allowed');
        let rawBody;
        try {
            rawBody = await readBoundedBody(req);
        }
        catch (err) {
            return sendJsonError(res, 413, err instanceof Error ? err.message : 'Payload too large');
        }
        let body;
        try {
            body = (rawBody.trim() ? JSON.parse(rawBody) : {});
        }
        catch {
            return sendJsonError(res, 400, 'Malformed JSON request body');
        }
        if (subPath.includes(':countTokens')) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ totalTokens: estimateCountTokens(body) }));
            return;
        }
        const isStream = subPath.includes(':streamGenerateContent');
        const wantSse = isStream && (url.searchParams.get('alt') === 'sse' || String(req.headers.accept ?? '').includes('text/event-stream'));
        // Short-circuit Antigravity background title generation so it never burns a primary model turn.
        if (isBackgroundTitleRequest(subPath, body)) {
            const payload = {
                candidates: [{ content: { role: 'model', parts: [{ text: 'Antigravity Session' }] }, finishReason: 'STOP', index: 0 }],
                usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2, totalTokenCount: 3 },
            };
            if (wantSse) {
                res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
                res.end(`data: ${JSON.stringify(payload)}\n\n`);
            }
            else {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(isStream ? [payload] : payload));
            }
            return;
        }
        const llm = getOptionalService(this.ctx, 'llm');
        if (!llm || typeof llm.stream !== 'function') {
            return sendJsonError(res, 503, 'DSH ctx.llm service unavailable');
        }
        // Listen on `res` (not `req`): in Node 18+, `req` emits 'close' as soon as its body finishes reading.
        const controller = new AbortController();
        const onClose = () => { if (!res.writableEnded)
            controller.abort(); };
        res.once('close', onClose);
        let headersCommitted = false;
        let emittedCount = 0;
        const streamState = createGeminiStreamState();
        const bufferedPayloads = [];
        const emittedToolCallIds = [];
        const completedReasoningBlocks = [];
        let reasoningDeltaFallback = '';
        let terminalError;
        const commitStreamHeaders = () => {
            if (headersCommitted)
                return;
            headersCommitted = true;
            if (wantSse) {
                res.writeHead(200, {
                    'Content-Type': 'text/event-stream',
                    'Cache-Control': 'no-cache',
                    'Connection': 'keep-alive',
                    'X-Accel-Buffering': 'no',
                });
            }
            else {
                res.writeHead(200, { 'Content-Type': 'application/json' });
            }
        };
        try {
            const options = await geminiRequestToDshOptions(body, target, this.createImageResolver(), (callId) => routeState.replayByToolCallId.get(callId));
            const stream = llm.stream({ ...options, signal: controller.signal });
            for await (const chunk of stream) {
                if (chunk.type === 'reasoning-delta' && chunk.text) {
                    reasoningDeltaFallback += chunk.text;
                }
                else if (chunk.type === 'block-end') {
                    if (chunk.block.type === 'reasoning')
                        completedReasoningBlocks.push(chunk.block);
                    else if (chunk.block.type === 'tool-call')
                        emittedToolCallIds.push(String(chunk.block.id));
                }
                else if (chunk.type === 'finish') {
                    if (chunk.reason.kind === 'error') {
                        terminalError = extractFailureStatus(chunk.reason.failure);
                        this.ctx.logger?.warn?.(`dsh-agy-acp/provider: upstream DSH stream error (${target.provider}/${target.model}): ${terminalError.message}`);
                        break;
                    }
                    if (chunk.reason.kind === 'aborted') {
                        if (!res.writableEnded)
                            res.end();
                        return;
                    }
                    const reasoningBlocks = completedReasoningBlocks.length > 0
                        ? completedReasoningBlocks
                        : (reasoningDeltaFallback.length > 0 ? [{ type: 'reasoning', text: reasoningDeltaFallback }] : []);
                    rememberReplay(routeState.replayByToolCallId, emittedToolCallIds, reasoningBlocks, chunk.replayState);
                }
                const payloads = dshChunkToGeminiPayloads(chunk, streamState);
                for (const payload of payloads) {
                    emittedCount += 1;
                    if (wantSse) {
                        commitStreamHeaders();
                        res.write(`data: ${JSON.stringify(payload)}\n\n`);
                    }
                    else {
                        bufferedPayloads.push(payload);
                    }
                }
            }
            if (terminalError) {
                return sendJsonError(res, terminalError.status, terminalError.message, wantSse);
            }
            if (emittedCount === 0) {
                return sendJsonError(res, 502, 'Upstream DSH provider returned an empty stream', wantSse);
            }
            if (wantSse) {
                res.end();
            }
            else {
                commitStreamHeaders();
                res.end(JSON.stringify(isStream ? bufferedPayloads : bufferedPayloads[bufferedPayloads.length - 1]));
            }
        }
        catch (err) {
            if (controller.signal.aborted) {
                if (!res.writableEnded)
                    res.end();
                return;
            }
            const { status, message } = extractFailureStatus(err);
            this.ctx.logger?.warn?.(`dsh-agy-acp/provider: bridge request failed (${target.provider}/${target.model}): ${message}`);
            sendJsonError(res, status, message, wantSse);
        }
        finally {
            res.off('close', onClose);
        }
    }
}
//# sourceMappingURL=loopback-server.js.map