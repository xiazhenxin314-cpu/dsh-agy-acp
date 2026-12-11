import type { ThirdPartyBridgeAdapter } from '../adapter-contract.js';
export declare const IMAGE_GEN_TOOL_NAMES: readonly ["generate_image", "generate_images", "edit_image", "decompose_image_layers", "find_inspiration", "canvas_state", "view_canvas"];
export declare function createImageGenAdapter(): ThirdPartyBridgeAdapter;
