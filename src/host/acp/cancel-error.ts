/** ACP cancellation must be confirmed by the peer before its binding can be reused. */
/** How long a cancel notification may take before the binding is voided. */
export const DEFAULT_CANCEL_ACK_MS = 5000

/**
 * Raised when the ACP peer did not confirm settlement of a prompt we cancelled.
 * The caller must void the ACP session/link binding and must not reuse it.
 */
export class AcpCancelUnconfirmedError extends Error {
  readonly code = 'ACP_CANCEL_UNCONFIRMED'
  readonly sessionId: string
  readonly acpSessionId: string
  readonly reason: 'timeout' | 'link-closed' | 'error'

  constructor(
    sessionId: string,
    acpSessionId: string,
    reason: 'timeout' | 'link-closed' | 'error',
    options?: { readonly cause?: unknown },
  ) {
    super(`dsh-agy-acp: the ACP prompt was not confirmed settled (${reason})`)
    this.name = 'AcpCancelUnconfirmedError'
    this.sessionId = sessionId
    this.acpSessionId = acpSessionId
    this.reason = reason
    if (options?.cause !== undefined) this.cause = options.cause
  }
}
