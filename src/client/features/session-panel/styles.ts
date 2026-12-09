/**
 * Session-panel `子智能体` section styling: the native Session panel row
 * (28px line, 6px status dot, 13px label, 12px tabular duration, trailing
 * chevron) rebuilt from the primitive's markup with only `--dsw-alias-*` tokens.
 *
 * @module client/features/session-panel/styles
 */
export const AGY_SUBAGENTS_CSS = `
.agy-subagents {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.agy-subagents-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
  padding: 4px 6px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: inherit;
  width: 100%;
  text-align: left;
  font: inherit;
}
button.agy-subagents-row { cursor: pointer; }
@media (hover: hover) {
  button.agy-subagents-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
}
.agy-subagents-row:focus-visible {
  outline: 1px solid var(--dsw-alias-border-selected);
  outline-offset: -1px;
}
.agy-subagents-dot {
  flex: none;
  width: 6px;
  height: 6px;
  margin: 0 5px;
  border-radius: 50%;
  background: var(--dsw-alias-state-business-primary);
}
.agy-subagents-dot[data-state='completed'] { background: var(--dsw-alias-state-success-primary); }
.agy-subagents-dot[data-state='failed'] { background: var(--dsw-alias-state-error-primary); }
.agy-subagents-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.agy-subagents-duration {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  line-height: 20px;
  white-space: nowrap;
}
.agy-subagents-chevron {
  display: inline-flex;
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}
.agy-subagents-fold {
  align-self: flex-start;
  border: 0;
  padding: 4px 6px;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}
@media (hover: hover) {
  .agy-subagents-fold:hover { color: var(--dsw-alias-label-primary); }
}
.agy-subagents-progress {
  min-width: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-tertiary);
  font: var(--dsw-font-xxs-12);
  font-variant-numeric: tabular-nums;
  text-overflow: ellipsis;
  white-space: nowrap;
}
`
