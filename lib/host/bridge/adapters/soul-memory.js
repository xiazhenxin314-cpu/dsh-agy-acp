export const SOUL_MEMORY_TOOL_NAMES = [
    'memory_recall',
    'memory_write_root',
    'memory_write_logfile',
    'memory_correct',
    'memory_creator',
];
const normalize = (v) => typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
function readSection(sections, name) {
    const found = sections.find((s) => s.name === name && !s.retire);
    return normalize(found?.text);
}
export function createSoulMemoryAdapter() {
    const fallbackCache = new Map();
    return {
        id: 'dsh-soul-memory',
        sourceLabel: 'dsh-soul-memory',
        unwrapToolNames: SOUL_MEMORY_TOOL_NAMES,
        probeToolNames: SOUL_MEMORY_TOOL_NAMES,
        attach(ctx) {
            const disposeDisposed = ctx.on('agent/disposed', ({ agent }) => {
                fallbackCache.delete(String(agent.id));
            });
            const disposeAssemble = ctx.on('system-prompt/assemble', async (assembly, context, next) => {
                const result = (await next()) ?? assembly;
                const agentId = context?.agent?.id ? String(context.agent.id) : undefined;
                if (agentId) {
                    const sections = Array.isArray(result?.sections) ? result.sections : [];
                    const soul = readSection(sections, 'deployment:soul');
                    const memory = readSection(sections, 'deployment:memory');
                    if (soul === null && memory === null) {
                        fallbackCache.delete(agentId);
                    }
                    else {
                        fallbackCache.set(agentId, { soul, memory });
                    }
                }
                return result;
            });
            return () => {
                disposeAssemble();
                disposeDisposed();
                fallbackCache.clear();
            };
        },
        clearSession(sessionOrAgentId) {
            fallbackCache.delete(sessionOrAgentId);
        },
        matchTools(liveTools) {
            return SOUL_MEMORY_TOOL_NAMES.filter((name) => liveTools.has(name));
        },
        prepareContextSections({ agent, rawSections }) {
            const agentId = String(agent.id);
            const cached = fallbackCache.get(agentId);
            const soul = readSection(rawSections, 'deployment:soul') ?? cached?.soul ?? null;
            const memory = readSection(rawSections, 'deployment:memory') ?? cached?.memory ?? null;
            const out = [];
            if (soul) {
                out.push({
                    sectionId: 'dsh:soul',
                    title: 'SOUL 上下文 (SOUL.md)',
                    defaultOrder: 0,
                    sourceLabel: 'dsh-soul-memory',
                    content: `<dsh_soul>\n${soul}\n</dsh_soul>`,
                });
            }
            if (memory) {
                out.push({
                    sectionId: 'dsh:memory',
                    title: 'MEMORY 上下文 (MEMORY.md)',
                    defaultOrder: 10,
                    sourceLabel: 'dsh-soul-memory',
                    content: `<dsh_memory>\n${memory}\n</dsh_memory>`,
                });
            }
            return out;
        },
    };
}
//# sourceMappingURL=soul-memory.js.map