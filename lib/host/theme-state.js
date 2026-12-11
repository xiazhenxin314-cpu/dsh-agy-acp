const activeRegistrations = new Map();
let activeWriter;
function syncActiveWriter() {
    activeWriter = undefined;
    for (const writer of activeRegistrations.values()) {
        if (writer)
            activeWriter = writer;
    }
}
export function registerThemesActivation(writer) {
    const token = Symbol('themes-activation');
    activeRegistrations.set(token, writer);
    syncActiveWriter();
    let released = false;
    return () => {
        if (released)
            return;
        released = true;
        activeRegistrations.delete(token);
        syncActiveWriter();
    };
}
export function isThemesPluginEnabled() {
    return activeRegistrations.size > 0;
}
/**
 * Write theme settings through the theme entry's own row. A disabled engine
 * refuses the write (409) rather than reporting a change nobody persisted.
 */
export async function writeThemesConfig(payload) {
    if (!activeWriter || !isThemesPluginEnabled()) {
        return { status: 409, error: 'Theme engine is disabled' };
    }
    return activeWriter.write(payload);
}
//# sourceMappingURL=theme-state.js.map