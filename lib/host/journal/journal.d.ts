/** Native DSH V4 turn recorder: ACP updates -> canonical assistant/tool/step/turn events. */
import { type AcpTurnRecorder, type AcpTurnRecorderOptions } from './recorder-types.js';
export type { AcpTurnCompletion, AcpTurnRecorder, AcpTurnRecorderOptions, SessionAppendLike } from './recorder-types.js';
/** Build the one recorder that turns ACP updates into native DSH V4 session events. */
export declare function createAcpTurnRecorder(options: AcpTurnRecorderOptions): AcpTurnRecorder;
