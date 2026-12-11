export const PRESENT_TOOL_NAMES = ['present'];
export function createPresentAdapter() {
    return {
        id: 'dsh-present',
        sourceLabel: 'DSH 交付物 (present)',
        unwrapToolNames: PRESENT_TOOL_NAMES,
        probeToolNames: PRESENT_TOOL_NAMES,
        matchTools(liveTools) {
            return liveTools.has('present') ? ['present'] : [];
        },
        buildGuidance({ bridgedTools }) {
            if (!bridgedTools.has('present'))
                return null;
            return {
                sectionId: 'dsh:present-guidance',
                title: '交付物展示引导 (present)',
                defaultOrder: 25,
                content: [
                    '<dsh_present>',
                    'Call `mcp_dsh_present` when delivering generated files or visual outputs so they render as native deliverable cards in DSH Chat.',
                    '</dsh_present>',
                ].join('\n'),
            };
        },
    };
}
//# sourceMappingURL=present.js.map