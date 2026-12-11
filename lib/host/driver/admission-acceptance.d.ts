/**
 * Prompt acceptance recovery for one standalone ACP (AGY) Session.
 *
 * A retried browser prompt must observe the turn its earlier attempt already
 * admitted instead of running it twice, so this module reads the durable Session log
 * the way the pinned Session Controller does. Kept beside `./admission` because that
 * module owns the writing side of the same contract.
 *
 * @module host/driver/admission-acceptance
 */
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller';
import type { Session } from '@deepseek-ai/dsh-session';
/**
 * Whether one prompt request id already entered this Session's log.
 * Mirrors the Controller's acceptance recovery: inbox splices and user messages are
 * scanned in log order, a message is counted once by identity, fork-inherited messages
 * are not new requests in the child, and only `user`/`retry` sources carrying an
 * `rpcId` count. A retried prompt therefore observes its accepted turn instead of
 * running it twice.
 * @param session - Session whose durable log is read.
 * @param requestId - client-minted prompt identity to look for.
 * @returns whether that request id was already accepted.
 */
export declare function hasAcceptedRequest(session: Session, requestId: SessionRequestId): boolean;
