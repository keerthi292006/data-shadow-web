/// <reference types="vite/client" />

declare module '*.wasm?inline' {
  const dataUrl: string;
  export default dataUrl;
}

declare module '*.wasm?url' {
  const assetUrl: string;
  export default assetUrl;
}
