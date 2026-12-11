/** ACP cancellation must be confirmed by the peer before its binding can be reused. */
/** How long a cancel notification may take before the binding is voided. */
export const DEFAULT_CANCEL_ACK_MS = 5000;
/**
 * Raised when the ACP peer did not confirm settlement of a prompt we cancelled.
 * The caller must void the ACP session/link binding and must not reuse it.
 */
export class AcpCancelUnconfirmedError extends Error {
    code = 'ACP_CANCEL_UNCONFIRMED';
    sessionId;
    acpSessionId;
    reason;
    constructor(sessionId, acpSessionId, reason, options) {
        super(`dsh-agy-acp: the ACP prompt was not confirmed settled (${reason})`);
        this.name = 'AcpCancelUnconfirmedError';
        this.sessionId = sessionId;
        this.acpSessionId = acpSessionId;
        this.reason = reason;
        if (options?.cause !== undefined)
            this.cause = options.cause;
    }
}
//# sourceMappingURL=cancel-error.js.map