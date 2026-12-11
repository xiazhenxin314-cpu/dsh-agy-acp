import { basename } from 'node:path';
export function mapAcpKindToProxyTool(kind) {
    switch (kind) {
        case 'read':
            return 'acp_read';
        case 'edit':
        case 'delete':
        case 'move':
            return 'acp_edit';
        case 'execute':
            return 'acp_execute';
        case 'search':
            return 'acp_search';
        case 'fetch':
            return 'acp_fetch';
        case 'think':
            return 'acp_think';
        default:
            return 'acp_other';
    }
}
/** Seeds a tool state from the first ACP `tool_call`; `null` payloads count as absent. */
export function createToolState(tc) {
    return {
        acpToolCallId: tc.toolCallId,
        kind: tc.kind ?? 'other',
        title: tc.title || tc.name || 'ACP Tool',
        ...(tc.name ? { name: tc.name } : {}),
        status: tc.status ?? 'pending',
        content: tc.content ? [...tc.content] : [],
        locations: (tc.locations ?? []).map((l) => ({
            path: l.path,
            ...(l.line != null ? { line: l.line } : {}),
        })),
        ...(tc.rawInput != null ? { rawInput: tc.rawInput } : {}),
        ...(tc.rawOutput != null ? { rawOutput: tc.rawOutput } : {}),
    };
}
/** Whether a call has settled: a terminal status never regresses on later updates. */
function isTerminalStatus(status) {
    return status === 'completed' || status === 'failed';
}
/**
 * Merges one ACP tool-call update into its accumulated state.
 *
 * Null policy: an explicit `null` (and `undefined`) means "this update does not
 * supply the field" for every field, including `rawInput`/`rawOutput`. Null never
 * erases a prior value — later argument builders and approval views need the
 * command/cwd an earlier update supplied.
 *
 * Terminal status is sticky: once `completed` or `failed`, a later update cannot
 * regress the call to a running state.
 */
export function applyToolUpdate(state, upd) {
    if (upd.kind != null)
        state.kind = upd.kind;
    if (upd.title != null)
        state.title = upd.title;
    if (upd.name != null)
        state.name = upd.name;
    if (upd.status != null && !isTerminalStatus(state.status))
        state.status = upd.status;
    if (upd.content != null)
        state.content = [...upd.content];
    if (upd.locations != null) {
        state.locations = upd.locations.map((l) => ({
            path: l.path,
            ...(l.line != null ? { line: l.line } : {}),
        }));
    }
    if (upd.rawInput != null)
        state.rawInput = upd.rawInput;
    if (upd.rawOutput != null)
        state.rawOutput = upd.rawOutput;
}
/** The command ACP supplied; display text never substitutes for a missing argument. */
function extractCommand(rawInput) {
    if (rawInput && typeof rawInput === 'object') {
        const obj = rawInput;
        for (const k of ['command', 'CommandLine', 'cmd', 'script']) {
            if (typeof obj[k] === 'string' && obj[k].trim())
                return obj[k];
        }
    }
    return undefined;
}
function extractCwd(rawInput) {
    if (rawInput && typeof rawInput === 'object') {
        const obj = rawInput;
        for (const k of ['cwd', 'Cwd', 'workdir']) {
            if (typeof obj[k] === 'string' && obj[k].trim())
                return obj[k];
        }
    }
    return undefined;
}
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|svg)$/i;
function guessImageMime(pathOrUri) {
    const lower = pathOrUri.toLowerCase();
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg'))
        return 'image/jpeg';
    if (lower.endsWith('.webp'))
        return 'image/webp';
    if (lower.endsWith('.gif'))
        return 'image/gif';
    if (lower.endsWith('.svg'))
        return 'image/svg+xml';
    return 'image/png';
}
function fileUriToPath(uri) {
    if (!uri.startsWith('file://'))
        return undefined;
    try {
        return decodeURIComponent(new URL(uri).pathname);
    }
    catch {
        return uri.slice('file://'.length);
    }
}
function isImagePathCandidate(p) {
    const trimmed = p.trim();
    if (!trimmed || trimmed.length > 1024)
        return false;
    return IMAGE_EXT_RE.test(trimmed.split('?')[0] ?? trimmed);
}
function isImageGeneratorTool(state) {
    const name = (state.name ?? '').toLowerCase();
    const title = state.title.toLowerCase();
    if (name.includes('image') || name === 'generate_image' || name === 'generate_images' || name === 'edit_image') {
        return true;
    }
    if (name === 'invoke_subagent') {
        const raw = state.rawInput;
        if (raw && typeof raw === 'object') {
            const serialized = JSON.stringify(raw).toLowerCase();
            if (serialized.includes('image-generator') || serialized.includes('image_generator'))
                return true;
        }
        if (title.includes('image'))
            return true;
    }
    return title.includes('image-generator') || title.includes('generate_image');
}
function extractImagesAndResources(state) {
    const images = [];
    const resources = [];
    const seenImageKeys = new Set();
    const seenResourceUris = new Set();
    const pushImage = (img) => {
        const key = img.savedPath
            ? `path:${img.savedPath}`
            : img.uri
                ? `uri:${img.uri}`
                : img.data
                    ? `data:${img.mimeType}:${img.data.slice(0, 64)}:${img.data.length}`
                    : '';
        if (!key || seenImageKeys.has(key))
            return;
        seenImageKeys.add(key);
        images.push(img);
    };
    const pushResource = (res) => {
        if (!res.uri || seenResourceUris.has(res.uri))
            return;
        seenResourceUris.add(res.uri);
        resources.push(res);
    };
    const inspectContentBlock = (block) => {
        if (!block || typeof block !== 'object')
            return;
        const b = block;
        if (b.type === 'image' && typeof b.data === 'string' && typeof b.mimeType === 'string') {
            const uri = typeof b.uri === 'string' ? b.uri : undefined;
            const savedPath = uri ? fileUriToPath(uri) : undefined;
            pushImage({
                data: b.data,
                mimeType: b.mimeType,
                ...(savedPath ? { savedPath } : {}),
                ...(uri ? { uri } : {}),
            });
            return;
        }
        if (b.type === 'resource_link' && typeof b.uri === 'string') {
            const mimeType = typeof b.mimeType === 'string' ? b.mimeType : undefined;
            const name = typeof b.name === 'string' ? b.name : undefined;
            const title = typeof b.title === 'string' ? b.title : undefined;
            const resPath = fileUriToPath(b.uri) ?? (b.uri.startsWith('/') ? b.uri : undefined);
            pushResource({
                uri: b.uri,
                ...(name ? { name } : {}),
                ...(title ? { title } : {}),
                ...(mimeType ? { mimeType } : {}),
                ...(resPath ? { path: resPath } : {}),
            });
            if (mimeType?.startsWith('image/') || isImagePathCandidate(b.uri)) {
                const savedPath = fileUriToPath(b.uri) ?? (b.uri.startsWith('/') ? b.uri : undefined);
                pushImage({
                    mimeType: mimeType ?? guessImageMime(b.uri),
                    uri: b.uri,
                    ...(savedPath ? { savedPath } : {}),
                    ...(name || title ? { name: title ?? name } : {}),
                });
            }
            return;
        }
        if (b.type === 'resource' && b.resource && typeof b.resource === 'object') {
            const r = b.resource;
            if (typeof r.uri !== 'string')
                return;
            const mimeType = typeof r.mimeType === 'string' ? r.mimeType : undefined;
            const text = typeof r.text === 'string' ? r.text : undefined;
            const resPath = fileUriToPath(r.uri) ?? (r.uri.startsWith('/') ? r.uri : undefined);
            pushResource({
                uri: r.uri,
                ...(mimeType ? { mimeType } : {}),
                ...(resPath ? { path: resPath } : {}),
                ...(text !== undefined ? { text } : {}),
            });
            if (typeof r.blob === 'string' && mimeType?.startsWith('image/')) {
                const savedPath = fileUriToPath(r.uri);
                pushImage({
                    data: r.blob,
                    mimeType,
                    uri: r.uri,
                    ...(savedPath ? { savedPath } : {}),
                });
            }
        }
    };
    for (const item of state.content) {
        if (item.type === 'content') {
            inspectContentBlock(item.content);
        }
        else {
            inspectContentBlock(item);
        }
    }
    const imageGenContext = isImageGeneratorTool(state);
    const inspectRawValue = (val, depth = 0) => {
        if (depth > 5 || val == null)
            return;
        if (typeof val === 'string') {
            // Detect markdown images or explicit brain/image artifact paths in tool output text.
            const mdImageRe = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
            let m;
            while ((m = mdImageRe.exec(val)) !== null) {
                const target = m[2] ?? '';
                if (isImagePathCandidate(target)) {
                    const savedPath = fileUriToPath(target) ?? (target.startsWith('/') ? target : undefined);
                    pushImage({
                        mimeType: guessImageMime(target),
                        ...(savedPath ? { savedPath } : { uri: target }),
                        ...(m[1] ? { name: m[1] } : savedPath ? { name: basename(savedPath) } : {}),
                    });
                }
            }
            const absImageRe = /(?:file:\/\/)?(\/[^\s"'`<>()]+?\.(?:png|jpe?g|webp|gif))/gi;
            while ((m = absImageRe.exec(val)) !== null) {
                const p = m[1] ?? '';
                if (imageGenContext || p.includes('/.gemini/') || p.includes('/brain/')) {
                    pushImage({
                        mimeType: guessImageMime(p),
                        savedPath: p,
                        name: basename(p),
                    });
                }
            }
            return;
        }
        if (Array.isArray(val)) {
            for (const el of val)
                inspectRawValue(el, depth + 1);
            return;
        }
        if (typeof val === 'object') {
            const obj = val;
            if (obj.type === 'image' || obj.type === 'resource_link' || obj.type === 'resource') {
                inspectContentBlock(obj);
            }
            if (typeof obj.data === 'string' && typeof obj.mimeType === 'string' && obj.mimeType.startsWith('image/')) {
                pushImage({
                    data: obj.data,
                    mimeType: obj.mimeType,
                    ...(typeof obj.savedPath === 'string' ? { savedPath: obj.savedPath } : {}),
                    ...(typeof obj.path === 'string' ? { savedPath: obj.path } : {}),
                    ...(typeof obj.uri === 'string' ? { uri: obj.uri } : {}),
                    ...(typeof obj.name === 'string' ? { name: obj.name } : {}),
                });
            }
            for (const key of ['savedTo', 'savedPath', 'imagePath', 'outputPath', 'artifactPath', 'filePath', 'path']) {
                const candidate = obj[key];
                if (typeof candidate === 'string' && isImagePathCandidate(candidate)) {
                    if (imageGenContext || key !== 'path' || candidate.includes('/brain/')) {
                        const savedPath = fileUriToPath(candidate) ?? candidate;
                        pushImage({
                            mimeType: guessImageMime(savedPath),
                            savedPath,
                            name: basename(savedPath),
                        });
                    }
                }
            }
            for (const childKey of ['content', 'images', 'image', 'artifacts', 'files', 'result', 'output']) {
                if (childKey in obj)
                    inspectRawValue(obj[childKey], depth + 1);
            }
        }
    };
    inspectRawValue(state.rawOutput);
    return { images, resources };
}
function extractTextFromContent(content, rawOutput) {
    const parts = [];
    const fallbackParts = [];
    for (const item of content) {
        if (item.type === 'content') {
            if (item.content.type === 'text') {
                parts.push(item.content.text);
            }
            else if (item.content.type === 'resource_link') {
                fallbackParts.push(`[resource: ${item.content.title ?? item.content.name ?? item.content.uri}]`);
            }
            else if (item.content.type === 'resource') {
                if ('text' in item.content.resource) {
                    parts.push(item.content.resource.text);
                }
                else {
                    fallbackParts.push(`[resource: ${item.content.resource.uri}]`);
                }
            }
            else if (item.content.type === 'image') {
                fallbackParts.push(`[image: ${item.content.mimeType}]`);
            }
        }
        else if (item.type === 'diff') {
            parts.push(`Modified ${item.path}`);
        }
        else if (item.type === 'terminal') {
            parts.push(`[terminal:${item.terminalId}]`);
        }
    }
    if (parts.length > 0)
        return parts.join('\n');
    if (typeof rawOutput === 'string')
        return rawOutput;
    if (rawOutput !== undefined) {
        try {
            return JSON.stringify(rawOutput, null, 2);
        }
        catch {
            return String(rawOutput);
        }
    }
    if (fallbackParts.length > 0)
        return fallbackParts.join('\n');
    return '';
}
function extractDiff(content) {
    for (const item of content) {
        if (item.type === 'diff') {
            return {
                path: item.path,
                oldText: item.oldText ?? null,
                newText: item.newText,
            };
        }
    }
    return undefined;
}
/** Characters of one string retained in a persisted meta payload (64 KiB). */
export const PERSISTED_STRING_LIMIT = 64 * 1024;
/** Total retained characters across one bounded persisted payload (256 KiB). */
export const PERSISTED_TOTAL_CHAR_BUDGET = 256 * 1024;
/** Total traversed container/leaf nodes across one bounded persisted payload. */
export const PERSISTED_MAX_NODES = 2048;
/**
 * Bounds one opaque `rawInput`/`rawOutput` payload for persistence.
 *
 * Enforces per-string cap ({@link PERSISTED_STRING_LIMIT}), aggregate character
 * cap ({@link PERSISTED_TOTAL_CHAR_BUDGET}), node cap ({@link PERSISTED_MAX_NODES}),
 * and true cycle detection (stack-scoped backtracking so non-circular DAGs are
 * preserved rather than corrupted).
 */
export function boundPersistedPayload(value) {
    const budget = {
        remainingChars: PERSISTED_TOTAL_CHAR_BUDGET,
        remainingNodes: PERSISTED_MAX_NODES,
    };
    return boundPayloadValue(value, 0, new WeakSet(), budget);
}
function boundPayloadValue(value, depth, ancestors, budget) {
    if (budget.remainingNodes <= 0)
        return '[truncated: persisted payload node cap reached]';
    budget.remainingNodes -= 1;
    if (typeof value === 'string') {
        if (value.length > PERSISTED_STRING_LIMIT) {
            return `[truncated: ${value.length}-character string omitted at the ${PERSISTED_STRING_LIMIT}-character persisted payload cap]`;
        }
        if (value.length > budget.remainingChars) {
            budget.remainingChars = 0;
            return `[truncated: ${value.length}-character string omitted at the aggregate ${PERSISTED_TOTAL_CHAR_BUDGET}-character payload cap]`;
        }
        budget.remainingChars -= value.length;
        return value;
    }
    if (value === null || typeof value !== 'object')
        return value;
    if (value instanceof Date)
        return Number.isNaN(value.getTime()) ? null : value.toISOString();
    if (depth >= 32)
        return '[truncated: deeper than the 32-level persisted payload cap]';
    if (ancestors.has(value))
        return '[truncated: circular reference omitted]';
    ancestors.add(value);
    try {
        if (Array.isArray(value)) {
            const out = [];
            for (const item of value) {
                if (budget.remainingNodes <= 0 || budget.remainingChars <= 0) {
                    out.push('[truncated: remaining array elements omitted at payload cap]');
                    break;
                }
                out.push(boundPayloadValue(item, depth + 1, ancestors, budget));
            }
            return out;
        }
        const copy = {};
        for (const [key, child] of Object.entries(value)) {
            if (budget.remainingNodes <= 0 || budget.remainingChars <= 0) {
                copy.__truncated__ = 'remaining keys omitted at persisted payload cap';
                break;
            }
            copy[key] = boundPayloadValue(child, depth + 1, ancestors, budget);
        }
        return copy;
    }
    finally {
        ancestors.delete(value);
    }
}
export function buildPresentationMeta(state) {
    const proxyTool = mapAcpKindToProxyTool(state.kind);
    const command = extractCommand(state.rawInput);
    const cwd = extractCwd(state.rawInput);
    const diff = extractDiff(state.content);
    const outputText = extractTextFromContent(state.content, state.rawOutput);
    const { images, resources } = extractImagesAndResources(state);
    return {
        proxyTool,
        acpToolCallId: state.acpToolCallId,
        kind: String(state.kind),
        title: state.title,
        status: state.status,
        ...(state.name ? { toolName: state.name } : {}),
        ...(command ? { command } : {}),
        ...(cwd ? { cwd } : {}),
        ...(state.locations.length > 0 ? { locations: state.locations } : {}),
        ...(diff ? { diff } : {}),
        ...(outputText ? { outputText } : {}),
        ...(state.rawInput !== undefined ? { rawInput: boundPersistedPayload(state.rawInput) } : {}),
        ...(state.rawOutput !== undefined ? { rawOutput: boundPersistedPayload(state.rawOutput) } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(resources.length > 0 ? { resources } : {}),
    };
}
//# sourceMappingURL=tool-mapper.js.map