/**
 * Own tool card for AGY's `invoke_subagent` call, registered under the exact
 * wire name (WIRE-FACTS W-6). The wire carries `Role`, `TypeName` and `Prompt`
 * and settles the call in ~37 ms (W-9) while the parent reply keeps waiting, so
 * the card shows what was asked of the subagent and never presents the call's
 * own duration as background waiting.
 *
 * No child Session exists for this call (W-9): there is nothing to open, and
 * the card claims none.
 *
 * @module client/features/agy-tools/SubagentCard
 */
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ToolCallViewProps } from '@deepseek-ai/dsh-client-ui-tool/client'
import { AGY_WIRE_ARG } from '../../../shared/agy-tools.js'
import { formatDurationMs } from '../duration.js'

/** Full props of the registered `invoke_subagent` card. */
export type AgySubagentCardProps =
  PropsRuntime<'tool.call.toolview'>
  & PropsLocale<'agy-acp'>

/** Two-person glyph matching the native delegation icon's weight. */
function PeopleIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="6" cy="5" r="2.1" stroke="currentColor" strokeWidth="1.2" />
      <path d="M2.4 12.6c0-1.8 1.6-3 3.6-3s3.6 1.2 3.6 3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M10.4 4.2a1.9 1.9 0 0 1 0 3.5M12 12.6c0-1.4-.6-2.4-1.6-3" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

function firstLine(text: string | undefined): string | undefined {
  return text?.trimStart().split(/\r?\n/u, 1)[0]?.trim() || undefined
}

/** The recorded result of a settled call, or undefined while it is running. */
function settledOf(block: ToolCallViewProps['block']): Extract<ToolCallViewProps['block'], { kind: 'tool-result' }> | undefined {
  return 'kind' in block && block.kind === 'tool-result' ? block : undefined
}

/**
 * Render one `invoke_subagent` call.
 * @param props - Call phase data, the row's disclosure hook, and copy.
 * @returns a one-line row with role/type/prompt details when expanded.
 */
export function AgySubagentCard({ block, useDisclosure, t }: AgySubagentCardProps) {
  const { expanded, toggle } = useDisclosure()
  const role = block.args.text(AGY_WIRE_ARG.subagent.role)?.trim()
  const typeName = block.args.text(AGY_WIRE_ARG.subagent.typeName)?.trim()
  const prompt = block.args.text(AGY_WIRE_ARG.subagent.prompt)
  const settled = settledOf(block)
  const failed = settled?.isError === true
  // A real call duration only when the recorded result carries both timestamps
  // and the call actually took time: a spawn's measured 37 ms stays hidden.
  const callMs = settled !== undefined && typeof settled.callTime === 'number'
    ? settled.time - settled.callTime
    : null
  const duration = callMs !== null && callMs >= 1000 ? formatDurationMs(callMs, t) : null
  const summary = [role, typeName].filter((part): part is string => Boolean(part)).join(' · ')
    || firstLine(prompt)
    || t('tool.subagentDispatched')
  const state = failed ? 'failed' : settled !== undefined ? 'completed' : 'in_progress'
  const fields = [
    { name: t('tool.subagentRole'), value: role },
    { name: t('tool.subagentType'), value: typeName },
  ].filter((field): field is { name: string; value: string } => Boolean(field.value))

  return (
    <div className="agy-subagent-card" data-agy-subagent-card="">
      <button
        type="button"
        className="agy-subagent-card__row"
        aria-expanded={expanded}
        aria-label={t('tool.subagentDetails')}
        onClick={toggle}
      >
        <span className="agy-subagent-card__icon"><PeopleIcon /></span>
        <span className="agy-subagent-card__title">{t('tool.subagentTitle')}</span>
        <span className="agy-subagent-card__sep" aria-hidden="true" />
        <span className="agy-subagent-card__summary">{summary}</span>
        {duration === null ? null : <span className="agy-subagent-card__duration">{t('tool.subagentDuration', { duration })}</span>}
        <span className="agy-subagent-card__dot" data-state={state} aria-hidden="true" />
      </button>
      {expanded ? (
        <div className="agy-subagent-card__body">
          {fields.map(field => (
            <div className="agy-subagent-card__field" key={field.name}>
              <span className="agy-subagent-card__field-name">{field.name}</span>
              <span className="agy-subagent-card__value">{field.value}</span>
            </div>
          ))}
          {prompt ? (
            <div className="agy-subagent-card__field">
              <span className="agy-subagent-card__field-name">{t('tool.subagentPrompt')}</span>
              <pre className="agy-subagent-card__prompt">{prompt}</pre>
            </div>
          ) : null}
          <span>{t('tool.subagentWait')}</span>
        </div>
      ) : null}
    </div>
  )
}
