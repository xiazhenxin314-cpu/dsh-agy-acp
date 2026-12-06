/**
 * Public surface of the native DSH V4 ACP turn recorder.
 *
 * ACP delivers one model round as text/thought deltas plus whole tool calls whose
 * terminal status arrives later. DSH V4 allows one `assistant/message` per step and
 * requires every `tool/call` it advertises to be resolved before `step/end`, so
 * `createAcpTurnRecorder` commits a step's single message when its lazily batched
 * calls are first updated (or when the turn ends), settles the calls, and only then
 * closes the step; text or calls queued behind that message open the next sequential
 * step. ACP reports token usage once, on the prompt response: live steps account at
 * zero and the turn's authoritative usage is attached exactly once to the step that
 * is still open at completion, or to a final empty-content accounting message when a
 * tool-only final round already committed its step. `usage_update` stays context
 * occupancy only. Unreported or abandoned calls settle as explicit failures; terminal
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
