/** Built-in third-party / deep-capability adapters bundled inside `@xiaoxia/dsh-agy-acp/bridge`. */
import type { ThirdPartyBridgeAdapter } from '../adapter-contract.js'
import { createImageGenAdapter } from './image-gen.js'
import { createPresentAdapter } from './present.js'
import { createSoulMemoryAdapter } from './soul-memory.js'

export function createBuiltinBridgeAdapters(): readonly ThirdPartyBridgeAdapter[] {
  return [
    createSoulMemoryAdapter(),
    createImageGenAdapter(),
    createPresentAdapter(),
  ]
}
