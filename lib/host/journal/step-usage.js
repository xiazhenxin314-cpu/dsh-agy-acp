import { readAgyModelStepAfter, readAgyModelStepBaseline, } from '../acp/conversation-db.js';
export function createStepUsageSource() {
    return { disabled: false };
}
/** Project the authoritative response buckets without inventing any. */
function usageFromParsed(parsed) {
    return {
        inputTokens: parsed.inputTokens,
        outputTokens: parsed.outputTokens,
        totalTokens: parsed.totalTokens,
        ...(parsed.cachedReadTokens === undefined ? {} : { cacheReadTokens: parsed.cachedReadTokens }),
        ...(parsed.cachedWriteTokens === undefined ? {} : { cacheWriteTokens: parsed.cachedWriteTokens }),
        ...(parsed.thoughtTokens === undefined ? {} : { reasoningTokens: parsed.thoughtTokens }),
    };
}
function warn(options, message) {
    try {
        options.onWarning?.(message);
    }
    catch {
        // A logging hook must never break accounting.
    }
}
function disable(source, reason, options) {
    if (source.disabled)
        return;
    source.disabled = true;
    source.reason = reason;
    warn(options, `agy-acp: per-step usage disabled (${reason}); prompt totals stay authoritative`);
}
/**
 * Open the ledger for one ACP prompt request.
 *
 * Reads the current model-call high-water mark before the prompt is sent, so
 * steps from earlier requests on the same ACP session are never attributed
 * again. Never throws; an unreadable database simply yields no per-step data.
 */
export function createStepUsageCursor(acpSessionId, options = {}) {
    const source = options.source ?? createStepUsageSource();
    const dbOptions = options.dataRoot === undefined ? undefined : { dataRoot: options.dataRoot };
    let lastIndex = 0;
    let baselineUnknown = false;
    let missedRound = false;
    try {
        const baseline = readAgyModelStepBaseline(acpSessionId, dbOptions);
        if (baseline.kind === 'known') {
            lastIndex = baseline.index;
        }
        else if (baseline.kind === 'absent') {
            // No file at the expected path, so it cannot hide older rows; if AGY
            // creates it later every row belongs to this request.
            lastIndex = 0;
        }
        else if (options.fresh !== true) {
            // A present but unreadable database could hold earlier requests' rows.
            baselineUnknown = true;
        }
    }
    catch {
        if (options.fresh !== true)
            baselineUnknown = true;
    }
    const ledger = {
        inputTokens: 0,
        cachedReadTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        steps: 0,
    };
    const takeStep = () => {
        if (source.disabled || baselineUnknown || missedRound)
            return undefined;
        let read;
        try {
            read = readAgyModelStepAfter(acpSessionId, lastIndex, dbOptions);
        }
        catch {
            missedRound = true;
            return undefined;
        }
        if (read.kind === 'none') {
            missedRound = true;
            return undefined;
        }
        if (read.kind === 'unknown') {
            missedRound = true;
            warn(options, `agy-acp: per-step usage read failed (${read.reason}); falling back to prompt totals for this request`);
            return undefined;
        }
        if (read.kind === 'invalid') {
            // Advance past the bad row so it is not retried every step, then stop claiming.
            lastIndex = read.index;
            disable(source, 'invalid-step', options);
            return undefined;
        }
        const step = read.step;
        lastIndex = step.index;
        ledger.inputTokens += step.inputTokens;
        ledger.cachedReadTokens += step.cachedReadTokens;
        ledger.outputTokens += step.outputTokens;
        ledger.reasoningTokens += step.reasoningTokens;
        ledger.totalTokens += step.totalTokens;
        ledger.steps += 1;
        return {
            inputTokens: step.inputTokens,
            outputTokens: step.outputTokens,
            totalTokens: step.totalTokens,
            cacheReadTokens: step.cachedReadTokens,
            reasoningTokens: step.reasoningTokens,
        };
    };
    const reconcile = (authoritative) => {
        if (authoritative === undefined) {
            // Soft yield: the ACP request is still running; keep the ledger for the next turn.
            return { remainder: undefined, matched: false, disabled: source.disabled, reason: 'no-authoritative' };
        }
        if (ledger.steps === 0) {
            // Nothing was attributed to a step, so the prompt response is the only
            // claim and handing back all of it cannot double count. This stays true
            // when the source is disabled or the baseline is unknown: the caller can
            // keep writing turn usage without losing a later turn's totals.
            const reason = source.disabled
                ? 'source-disabled'
                : baselineUnknown ? 'unknown-baseline' : 'no-steps';
            return { remainder: usageFromParsed(authoritative), matched: false, disabled: source.disabled, reason };
        }
        if (source.disabled) {
            // Steps were already claimed; a full response remainder would double count
            // and the partial ledger is not trustworthy enough to subtract.
            return { remainder: undefined, matched: false, disabled: true, reason: 'source-disabled' };
        }
        if (baselineUnknown) {
            // Unreachable: an unknown baseline never attributes a step.
            return { remainder: undefined, matched: false, disabled: false, reason: 'unknown-baseline' };
        }
        const remIn = authoritative.inputTokens - ledger.inputTokens;
        const remOut = authoritative.outputTokens - ledger.outputTokens;
        const remRead = authoritative.cachedReadTokens === undefined
            ? undefined
            : authoritative.cachedReadTokens - ledger.cachedReadTokens;
        const remWrite = authoritative.cachedWriteTokens === undefined
            ? undefined
            : authoritative.cachedWriteTokens;
        const remThought = authoritative.thoughtTokens === undefined
            ? undefined
            : authoritative.thoughtTokens - ledger.reasoningTokens;
        if (remIn < 0 || remOut < 0
            || (remRead !== undefined && remRead < 0)
            || (remWrite !== undefined && remWrite < 0)
            || (remThought !== undefined && remThought < 0)) {
            disable(source, 'negative-remainder', options);
            return { remainder: undefined, matched: false, disabled: true, reason: 'negative-remainder' };
        }
        const remTotal = authoritative.totalTokens - ledger.totalTokens;
        const knownRemainder = remIn + remOut + (remRead ?? 0) + (remWrite ?? 0);
        const exactTotal = remRead !== undefined && remWrite !== undefined;
        const consistent = Number.isSafeInteger(remTotal) && remTotal >= 0
            && (exactTotal ? remTotal === knownRemainder : remTotal >= knownRemainder);
        if (!consistent) {
            disable(source, 'inconsistent-total', options);
            return { remainder: undefined, matched: false, disabled: true, reason: 'inconsistent-total' };
        }
        const remainder = {
            inputTokens: remIn,
            outputTokens: remOut,
            totalTokens: remTotal,
            ...(remRead === undefined ? {} : { cacheReadTokens: remRead }),
            ...(remWrite === undefined ? {} : { cacheWriteTokens: remWrite }),
            ...(remThought === undefined ? {} : { reasoningTokens: remThought }),
        };
        return { remainder, matched: true, disabled: false };
    };
    return {
        acpSessionId,
        get steps() { return ledger.steps; },
        get disabled() { return source.disabled; },
        takeStep,
        reconcile,
    };
}
//# sourceMappingURL=step-usage.js.map