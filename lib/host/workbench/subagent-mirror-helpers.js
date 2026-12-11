/**
 * Pure event-projection and state-reconstruction helpers for `SubagentMirrorManager`.
 * Strictly async-safe (zero filesystem I/O).
 */
import { createHash } from 'node:crypto';
export const AGY_MIRROR_PREFIX = 'agym-';
export const MAX_ENTRY_CHARS = 8_192;
export function appendCustomEvent(session, type, data) {
    const fn = session.append;
    fn.call(session, type, data);
}
export async function readSessionEvents(session) {
    const s = session;
    try {
        if (typeof s.readEvents === 'function') {
            const res = await s.readEvents();
            if (Array.isArray(res))
                return res;
        }
        if (typeof s.snapshotEvents === 'function') {
            const res = s.snapshotEvents();
            if (Array.isArray(res))
                return res;
        }
        if (Array.isArray(s.events))
            return s.events;
    }
    catch {
        // Fall back to empty when the session log cannot be inspected.
    }
    return [];
}
export function truncateText(text, max = MAX_ENTRY_CHARS) {
    if (text.length <= max)
        return text;
    return `${text.slice(0, max - 16)}\n...[truncated]`;
}
export function sanitizeLabel(item) {
    const raw = item.agentName && item.title && item.title !== item.agentName
        ? `${item.agentName}: ${item.title}`
        : (item.agentName || item.title || 'Antigravity Subagent');
    const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 120);
    // DSH subagent/catalog reserves the 'Side: ' prefix for side-questions.
    return cleaned.startsWith('Side: ') ? `AGY ${cleaned}` : cleaned;
}
export function deriveMirrorChildId(parentSessionId, stableKey) {
    const digest = createHash('sha256').update(`${parentSessionId}:${stableKey}`).digest('hex').slice(0, 24);
    return `${AGY_MIRROR_PREFIX}${digest}`;
}
export function isAgyMirrorChildId(sessionId) {
    return sessionId.startsWith(AGY_MIRROR_PREFIX);
}
export function formatTranscriptEntry(entry) {
    if (entry.type === 'user') {
        const text = (entry.text ?? '').trim();
        return text ? { role: 'user', text: truncateText(text) } : null;
    }
    if (entry.type === 'thought') {
        const text = (entry.thinking ?? entry.text ?? '').trim();
        return text ? { role: 'assistant', text: truncateText(`[thought] ${text}`) } : null;
    }
    if (entry.type === 'tool_call') {
        const label = entry.toolName?.trim() || 'tool';
        const body = (entry.text ?? (entry.args !== undefined ? JSON.stringify(entry.args) : '')).trim();
        return { role: 'assistant', text: truncateText(`[tool:${label}] ${body}`.trim()) };
    }
    if (entry.type === 'tool_result') {
        const label = entry.toolName?.trim() || 'tool';
        const body = (entry.text ?? (entry.result !== undefined ? JSON.stringify(entry.result) : '')).trim();
        return body ? { role: 'assistant', text: truncateText(`[result:${label}] ${body}`) } : null;
    }
    const text = (entry.text ?? '').trim();
    if (!text)
        return null;
    const prefix = entry.type === 'error' ? '[error] ' : '';
    return { role: 'assistant', text: truncateText(`${prefix}${text}`) };
}
export function reconstructMirrorState(events) {
    let turnOpen = false;
    let step = 0;
    let userMessages = 0;
    let assistantMessages = 0;
    let settled = false;
    let hasDescriptor = false;
    for (const ev of events) {
        if (ev?.type === 'subagent/descriptor')
            hasDescriptor = true;
        else if (ev?.type === 'turn/start') {
            turnOpen = true;
            settled = false;
        }
        else if (ev?.type === 'turn/end') {
            turnOpen = false;
            settled = true;
        }
        else if (ev?.type === 'user/message')
            userMessages += 1;
        else if (ev?.type === 'assistant/message') {
            assistantMessages += 1;
            const evStep = typeof ev.data?.step === 'number' ? ev.data.step : assistantMessages;
            if (evStep > step)
                step = evStep;
        }
    }
    const promptWritten = userMessages > 0;
    const mirroredEntries = Math.max(0, userMessages - 1) + assistantMessages;
    return { turnOpen, step, promptWritten, mirroredEntries, settled, hasDescriptor };
}
//# sourceMappingURL=subagent-mirror-helpers.js.map