/**
 * Shared verbatim system-prompt builder for Antigravity ACP.
 *
 * Guarantees 100% parity between what `llm-adapter.ts` sends in
 * `_meta.antigravity.systemPrompt.append` and what `trajectory-prompt.ts`
 * records in DSH Trajectory `系统提示词`.
 *
 * @module host/adapter/prompt-parts
 */

export interface ForwardedPromptSection {
  readonly id: string
  readonly title: string
  readonly content: string
}

export interface BuildForwardedSystemPromptInput {
  readonly soul?: string | null
  readonly memory?: string | null
  readonly mcpDescriptors?: readonly { readonly name: string; readonly description: string }[]
  readonly imageGenDefaultHint?: string | null
}

function normalizeNonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function stripOuterTag(text: string, tag: string): string {
  const open = `<${tag}>`
  const close = `</${tag}>`
  const trimmed = text.trim()
  if (trimmed.startsWith(open) && trimmed.endsWith(close)) {
    return trimmed.slice(open.length, trimmed.length - close.length).trim()
  }
  return trimmed
}

/**
 * Build the exact ordered prompt sections forwarded to Antigravity ACP.
 * Emits sections ONLY when their underlying content is actually non-empty,
 * with zero synthetic meta-prose.
 */
export function buildForwardedSystemPromptParts(
  input: BuildForwardedSystemPromptInput,
): readonly ForwardedPromptSection[] {
  const sections: ForwardedPromptSection[] = []

  const soul = normalizeNonEmpty(input.soul)
  if (soul !== null) {
    sections.push({
      id: 'dsh:soul',
      title: 'DSH Soul',
      content: `<dsh_soul>\n${soul}\n</dsh_soul>`,
    })
  }

  const memory = normalizeNonEmpty(input.memory)
  if (memory !== null) {
    sections.push({
      id: 'dsh:memory',
      title: 'DSH Memory',
      content: `<dsh_memory>\n${memory}\n</dsh_memory>`,
    })
  }

  const descriptors = (input.mcpDescriptors ?? []).filter((d) => d && d.name && d.name !== 'run_code')
  if (descriptors.length > 0) {
    const names = descriptors.map((d) => `mcp_dsh_${d.name}`)
    const toolLines = descriptors.map((d) => {
      const desc = normalizeNonEmpty(d.description)
      return desc ? `- mcp_dsh_${d.name}: ${desc}` : `- mcp_dsh_${d.name}`
    })
    const lines = [
      `DeepSeek Harness MCP tools enabled in this session: ${names.join(', ')}.`,
      ...toolLines,
    ]
    if (descriptors.some((d) => d.name === 'present')) {
      lines.push(
        'When producing separate final deliverable files for the user (reports, documents, spreadsheets, slides, or saved generated images), call `mcp_dsh_present` with their paths so DSH Chat renders native deliverable cards.',
      )
    }
    sections.push({
      id: 'dsh:mcp-tools',
      title: 'DSH MCP Tools',
      content: `<dsh_mcp_tools>\n${lines.join('\n')}\n</dsh_mcp_tools>`,
    })
  }

  const rawImageGenHint = normalizeNonEmpty(input.imageGenDefaultHint)
  if (rawImageGenHint !== null) {
    const inner = stripOuterTag(rawImageGenHint, 'dsh_image_gen')
    if (inner.length > 0) {
      sections.push({
        id: 'dsh:image-gen',
        title: 'DSH Image Generation',
        content: `<dsh_image_gen>\n${inner}\n</dsh_image_gen>`,
      })
    }
  }

  return sections
}

/**
 * Format forwarded prompt sections for `_meta.antigravity.systemPrompt.append`.
 * Returns `undefined` when nothing is forwarded.
 */
export function formatForwardedSystemPromptAppend(
  parts: readonly ForwardedPromptSection[],
): string | undefined {
  if (parts.length === 0) return undefined
  return parts.map((p) => p.content).join('\n\n')
}
