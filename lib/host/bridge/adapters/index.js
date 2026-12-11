import { createImageGenAdapter } from './image-gen.js';
import { createPresentAdapter } from './present.js';
import { createSoulMemoryAdapter } from './soul-memory.js';
export function createBuiltinBridgeAdapters() {
    return [
        createSoulMemoryAdapter(),
        createImageGenAdapter(),
        createPresentAdapter(),
    ];
}
//# sourceMappingURL=index.js.map