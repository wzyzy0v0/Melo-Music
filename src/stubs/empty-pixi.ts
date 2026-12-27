// Minimal no-op stubs for optional @pixi/* peer dependencies of @applemusic-like-lyrics/core.
// Melo uses the native WebGL MeshGradientRenderer exclusively and never instantiates PixiRenderer.
class Stub {}
export const Application = Stub;
export const Texture = { from: () => new Stub(), EMPTY: new Stub() };
export const utils = { clearTextureCache: () => {} };
export const Container = Stub;
export const BlurFilter = Stub;
export const BulgePinchFilter = Stub;
export const ColorMatrixFilter = Stub;
export const Sprite = Stub;
