// A file `bun build --compile` embeds, imported `with { type: "file" }`: its path.
declare module "*.onnx" {
  const path: string;
  export default path;
}

declare module "*.js" {
  const path: string;
  export default path;
}

declare module "onnxruntime-web/ort-wasm-simd-threaded.*" {
  const path: string;
  export default path;
}
