import { THEMES_ENTRY_ID } from '../shared/constants.js';
import { registerThemesWebRoutes } from './routes/themes-api.js';
import { getOptionalService } from './service-lookup.js';
import { registerThemesActivation } from './theme-state.js';
import { ThemesConfig, createThemesWriter, } from './themes-config.js';
export { ThemesConfig as Config };
export const name = THEMES_ENTRY_ID;
export function apply(ctx, config) {
    const writer = createThemesWriter({
        config,
        // Read lazily: the row a write lands on is the one running this activation,
        // and a Host without a configEditor can still read but never persists.
        getEntry: () => ctx.fiber?.entry,
        getEditor: () => getOptionalService(ctx, 'configEditor'),
    });
    ctx.effect(() => registerThemesActivation(writer), 'dsh-agy-acp-themes: theme engine activation');
    const scope = ctx.inject(['webServer'], (scopedCtx) => {
        scopedCtx.effect(() => registerThemesWebRoutes({ ctx: scopedCtx, writer }), 'dsh-agy-acp-themes: theme web routes');
    });
    ctx.effect(() => () => scope?.dispose?.(), 'dsh-agy-acp-themes: theme web routes teardown');
}
//# sourceMappingURL=themes.js.map