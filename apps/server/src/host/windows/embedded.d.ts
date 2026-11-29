// A file `bun build --compile` embeds, imported `with { type: "file" }`: its path (`tray.ts`, `supervise.ts`).
declare module "*.ico" {
  const path: string;
  export default path;
}

declare module "*.ps1" {
  const path: string;
  export default path;
}

// Setup's page and what it shows (`setup-server.ts`): the page's own files, and the brand's tokens, mark and font.
declare module "*.css" {
  const path: string;
  export default path;
}

declare module "*.js" {
  const path: string;
  export default path;
}

declare module "*.svg" {
  const path: string;
  export default path;
}

declare module "*.ttf" {
  const path: string;
  export default path;
}
