// A file `bun build --compile` embeds, imported `with { type: "file" }`: its path (`tray.ts`, `supervise.ts`).
declare module "*.ico" {
  const path: string;
  export default path;
}

declare module "*.ps1" {
  const path: string;
  export default path;
}

// Setup's page and what it shows (`setup-server.ts`): the page's own files, and the brand's tokens, mark and font. The
// patterns name those alone: any other `.js` or `.css` import stays a module the code must type for itself.
declare module "*/setup.css" {
  const path: string;
  export default path;
}

declare module "*/tokens.css" {
  const path: string;
  export default path;
}

declare module "*/setup.js" {
  const path: string;
  export default path;
}

declare module "*/setup-run.js" {
  const path: string;
  export default path;
}

declare module "*/setup-state.js" {
  export const LANGS: string[];
  export const STEPS: string[];
  export const S: Record<string, unknown>;
  export const live: () => string[];
  export const stepNow: () => string;
  const path: string;
  export default path;
}

declare module "*/setup-steps.js" {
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
