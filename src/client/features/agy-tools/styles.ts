/**
 * `invoke_subagent` card styling: the native Tool summary row's one-line
 * shape (16px leading glyph, 13px title, 2px dot, clipping summary) plus a
 * small expanded body. Only `--dsw-alias-*` tokens are read, so the card
 * follows the active theme.
 *
 * @module client/features/agy-tools/styles
 */
export const AGY_TOOLS_CSS = `
.agy-subagent-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.agy-subagent-card__row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  width: 100%;
  text-align: left;
  cursor: pointer;
  font: inherit;
}
.agy-subagent-card__row:focus-visible {
  outline: 1px solid var(--dsw-alias-border-selected);
  outline-offset: 2px;
  border-radius: var(--dsw-radius-sm);
}
.agy-subagent-card__icon {
  display: inline-flex;
  flex: none;
  color: var(--dsw-alias-label-secondary);
}
.agy-subagent-card__title {
  flex: none;
  font-size: 13px;
  line-height: 24px;
  color: var(--dsw-alias-label-primary);
}
.agy-subagent-card__sep {
  flex: none;
  width: 2px;
  height: 2px;
  border-radius: 1px;
  margin: 0 8px;
  background: var(--dsw-alias-label-caption);
}
.agy-subagent-card__summary {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  line-height: 24px;
  color: var(--dsw-alias-label-secondary);
}
.agy-subagent-card__duration {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 24px;
  white-space: nowrap;
}
.agy-subagent-card__dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-state-business-primary);
}
.agy-subagent-card__dot[data-state='completed'] { background: var(--dsw-alias-state-success-primary); }
.agy-subagent-card__dot[data-state='failed'] { background: var(--dsw-alias-state-error-primary); }
.agy-subagent-card__body {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px 0 8px 22px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.agy-subagent-card__field {
  display: flex;
  gap: 8px;
  min-width: 0;
}
.agy-subagent-card__field-name {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}
.agy-subagent-card__value {
  min-width: 0;
  overflow-wrap: anywhere;
}
.agy-subagent-card__prompt {
  margin: 0;
  max-height: 240px;
  overflow: auto;
  font: inherit;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--dsw-alias-label-primary);
}
`
