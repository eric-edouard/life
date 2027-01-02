// The shared overview page's own files (`overview-page.ts`): each import is a path.
declare module "*/overview-page.html" {
  const path: string;
  export default path;
}

declare module "*/overview.css" {
  const path: string;
  export default path;
}

declare module "*/overview.js" {
  const path: string;
  export default path;
}

declare module "*/overview-activity.js" {
  const path: string;
  export default path;
}

declare module "*/overview-draw.js" {
  export function endNoticeFor(
    kind: "connected" | "pairLater",
    current:
      | {
          computer: { health: string };
          detail: string;
          headline: string;
          life: readonly { health: string }[];
          needsHim: string | null;
          sources: readonly { health: string }[];
        }
      | undefined
  ): { detail: string; showLife: true; title: string };
  const path: string;
  export default path;
}

declare module "*/overview-flows.js" {
  const path: string;
  export default path;
}

declare module "*/overview-map.js" {
  const path: string;
  export default path;
}

declare module "*/overview-panel.js" {
  const path: string;
  export default path;
}

declare module "*/overview-press.js" {
  const path: string;
  export default path;
}

declare module "*/overview-screen.js" {
  const path: string;
  export default path;
}

declare module "*/overview-settings.js" {
  const path: string;
  export default path;
}

declare module "*/overview-settings-controls.js" {
  const path: string;
  export default path;
}

declare module "*/overview-settings-model.js" {
  const path: string;
  export default path;
}

declare module "*/overview-view.js" {
  export function noticeNowOf(ctx: {
    computerSentenceStart: () => string;
    endNoticeKind: "connected" | "pairLater" | undefined;
    failures: number;
    isInApp: boolean;
    isNotFound: boolean;
    isRefused: boolean;
    nativeHost: unknown;
    overview: unknown;
  }):
    | {
        detail: string;
        pairAgain?: true;
        retry?: true;
        showLife?: true;
        title: string;
      }
    | undefined;
  const path: string;
  export default path;
}

declare module "*/page-clock.js" {
  const path: string;
  export default path;
}

declare module "*/tokens.css" {
  const path: string;
  export default path;
}

declare module "*.ttf" {
  const path: string;
  export default path;
}

declare module "*.svg" {
  const path: string;
  export default path;
}

// The networks' marks.
declare module "*.png" {
  const path: string;
  export default path;
}
