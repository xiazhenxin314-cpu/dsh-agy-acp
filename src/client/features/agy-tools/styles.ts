/**
 * `invoke_subagent` card styling: aligns with DSH's native `DisclosureRow`,
 * `StateDot`, and `InspectButton` layout (24px row, hover chevron preview,
 * running pulse, hover/focus-visible inspect pill) using only `--dsw-*` tokens.
 *
 * @module client/features/agy-tools/styles
 */
export const AGY_TOOLS_CSS = `
@keyframes agy-subagent-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.45; }
}
.agy-subagent-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.agy-subagent-card__header {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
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
  flex: 1 1 auto;
  min-width: 0;
  text-align: left;
  cursor: pointer;
  font: inherit;
}
.agy-subagent-card__row:focus-visible,
.agy-subagent-card__inspect:focus-visible {
  outline: 1px solid var(--dsw-alias-border-selected);
  outline-offset: 2px;
  border-radius: var(--dsw-radius-sm);
}
.agy-subagent-card__leading {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex: none;
  color: var(--dsw-alias-label-secondary);
}
.agy-subagent-card__icon,
.agy-subagent-card__chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.agy-subagent-card__chevron {
  display: none;
}
.agy-subagent-card[data-expanded='true'] .agy-subagent-card__icon,
.agy-subagent-card__row:hover .agy-subagent-card__icon,
.agy-subagent-card__row:focus-visible .agy-subagent-card__icon {
  display: none;
}
.agy-subagent-card[data-expanded='true'] .agy-subagent-card__chevron,
.agy-subagent-card__row:hover .agy-subagent-card__chevron,
.agy-subagent-card__row:focus-visible .agy-subagent-card__chevron {
  display: inline-flex;
}
.agy-subagent-card__chevron-svg {
  transition: transform 120ms ease;
}
.agy-subagent-card__chevron-svg[data-expanded='true'] {
  transform: rotate(90deg);
}
.agy-subagent-card__title {
  flex: none;
  font-size: 13px;
  line-height: 24px;
  color: var(--dsw-alias-label-primary);
}
.agy-subagent-card[data-running='true'] .agy-subagent-card__title,
.agy-subagent-card[data-running='true'] .agy-subagent-card__summary {
  animation: agy-subagent-pulse 1.6s ease-in-out infinite;
}
.agy-subagent-card__sep {
  flex: none;
  width: 2px;
  height: 2px;
  border-radius: 1px;
  margin: 0 6px;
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
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-state-business-primary);
}
.agy-subagent-card__dot[data-state='in_progress'] {
  animation: agy-subagent-pulse 1.4s ease-in-out infinite;
}
.agy-subagent-card__dot[data-state='completed'] { background: var(--dsw-alias-state-success-primary); }
.agy-subagent-card__dot[data-state='failed'] { background: var(--dsw-alias-state-error-primary); }
.agy-subagent-card__inspect {
  flex: none;
  opacity: 0;
  pointer-events: none;
  height: 20px;
  padding: 0 7px;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-default));
  border-radius: var(--dsw-radius-pill, 999px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  font-size: 11px;
  line-height: 18px;
  cursor: pointer;
  transition: opacity 120ms ease, color 120ms ease, border-color 120ms ease;
}
.agy-subagent-card:hover .agy-subagent-card__inspect,
.agy-subagent-card:focus-within .agy-subagent-card__inspect {
  opacity: 1;
  pointer-events: auto;
}
.agy-subagent-card__inspect:hover {
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-selected);
}
@media (hover: none) {
  .agy-subagent-card__inspect {
    opacity: 1;
    pointer-events: auto;
  }
}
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
