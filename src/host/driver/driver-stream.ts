/**
 * Public surface of the native DSH V4 ACP turn recorder.
 *
 * ACP delivers one model round as text/thought chunks plus whole tool calls whose
 * terminal status arrives later. DSH V4 requires every `tool/call` to be advertised
 * first by an `assistant/message` tool-call block with identical id/name/arguments in
 * the same open step, so `createAcpTurnRecorder` closes each lazy batch on the first
 * tool-call update (or prompt completion): one assistant message for [reasoning, text,
 * tool-call blocks for ALL calls in the batch], then `tool/call` per advertised id,
 * then `tool/result` on terminal updates, then `step/end`; following text opens the
 * next step. Unreported or abandoned calls settle as explicit failures; terminal
 * states are sticky and every callId settles exactly once.
 *
 * @module host/driver/driver-stream
 */

export { emitAgentSafe } from './driver-native-events.js'
export { createAcpTurnRecorder } from './driver-recorder.js'
export type {
  AcpTurnCompletion,
  AcpTurnRecorder,
  AcpTurnRecorderOptions,
  SessionAppendLike,
} from './driver-recorder.js'
