/**
 * Native ModelSelect menu filtering (`@deepseek-ai/dsh-client-ui-model-selection`) without colliding on `conversation.input.model`.
 * Preserves `@xiaoxia/dsh-model-badges` (`conversation.input.model.label`) and DSH native menu/search/reasoning behavior.
 */
export const modelSelectorCss = `
html[data-agy-engine="agy-acp"] [data-model-menu] [role="menuitemradio"]:has([data-provider-id]:not([data-provider-id="agy-acp"])) {
  display: none !important;
}
html[data-agy-engine="agy-acp"] [data-model-menu] [data-menu-group]:has([data-provider-id]):not(:has([data-provider-id="agy-acp"])) {
  display: none !important;
}
html[data-agy-engine="agy-acp"] [data-model-menu] [data-slot="conversation.input.model.options"] {
  display: none !important;
}

html:not([data-agy-engine="agy-acp"]) [data-model-menu] [role="menuitemradio"]:has([data-provider-id="agy-acp"]) {
  display: none !important;
}
html:not([data-agy-engine="agy-acp"]) [data-model-menu] [data-menu-group]:has([data-provider-id="agy-acp"]):not(:has([data-provider-id]:not([data-provider-id="agy-acp"]))) {
  display: none !important;
}
`
