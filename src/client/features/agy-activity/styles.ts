/**
 * Resume-notice row styling: one 24px line in the transcript's context-row
 * shape (16px leading glyph, 13px title, 2px dot, clipping account), reading
 * only `--dsw-alias-*` tokens.
 *
 * @module client/features/agy-activity/styles
 */
export const AGY_ACTIVITY_CSS = `
.agy-notice {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  min-width: 0;
  font-size: 13px;
  line-height: 24px;
}
.agy-notice__icon {
  display: inline-flex;
  flex: none;
  color: var(--dsw-alias-label-secondary);
}
.agy-notice__title {
  flex: none;
  color: var(--dsw-alias-label-primary);
}
.agy-notice__sep {
  flex: none;
  width: 2px;
  height: 2px;
  border-radius: 1px;
  margin: 0 8px;
  background: var(--dsw-alias-label-caption);
}
.agy-notice__text {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-secondary);
  text-overflow: ellipsis;
  white-space: nowrap;
}
`
