/**
 * Contracts and state shapes of the native DSH V4 ACP turn recorder.
 *
 * Kept apart from the recorder implementation so `driver-recorder.ts` stays the turn
 * lifecycle only and inside the repository file budget, while `driver-stream.ts` keeps
 * re-exporting one public surface unchanged.
 *
 * @module host/driver/driver-recorder-types
 */
/** Whether an ACP call reports a terminal status. */
export function isTerminalStatus(status) {
    return status === 'completed' || status === 'failed';
}
//# sourceMappingURL=recorder-types.js.map