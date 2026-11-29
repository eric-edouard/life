// A file `bun build --compile` embeds, imported `with { type: "file" }`: its path (`tray.ts`, `supervise.ts`).
declare module "*.ico" {
  const path: string;
  export default path;
}

declare module "*.ps1" {
  const path: string;
  export default path;
}
