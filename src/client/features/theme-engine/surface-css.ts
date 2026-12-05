/** Deliberately limited to a highlight and a focus halo; native menu fills stay intact. */
export const surfaceCss = `
html[data-agy-theme="gemini-optical"] { --agy-acp-specular: #75bfff; }
html[data-agy-theme="prism-titanium"] { --agy-acp-specular: #a6b9de; }
html[data-agy-theme="editorial-warm"] { --agy-acp-specular: #dea482; }
html[data-agy-theme]::after {
  content: ""; position: fixed; inset: 0 0 auto; height: 1px; z-index: 20; pointer-events: none;
  background: linear-gradient(90deg, transparent, var(--agy-acp-specular), transparent); opacity: .6;
}
.agy-acp-engine-switch:focus-visible, .agy-acp-theme-trigger:focus-visible,
.agy-acp-theme-option:focus-visible, .agy-acp-tool-path:focus-visible, .agy-acp-tool-detail > summary:focus-visible {
  outline: 2px solid var(--dsw-alias-link); outline-offset: 2px;
}
html[data-agy-theme] :is(.agy-acp-engine-switch, .agy-acp-theme-trigger, .agy-acp-theme-option):focus-visible {
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--agy-acp-specular) 28%, transparent);
}
`
