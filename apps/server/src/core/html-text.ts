// A page or a mail's HTML as its text: what Life reads of HTML mail (`sources/mail/mail.ts`) and of a page an agent fetches
// (`agent-service/runtimes/web-fetch.ts`). ponytail: tags and entities only, no Markdown structure.

const MAX_UNICODE_CODE_POINT = 1_114_111;

const ENTITIES: Record<string, string> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
};

/** `html`'s text: styles, scripts and the head dropped, block ends as line breaks, tags removed, entities read. */
export const htmlTextOf = (html: string): string =>
  html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(x?)([0-9a-f]+);/gi, (entity, x: string, n: string) => {
      const code = Number.parseInt(n, x ? 16 : 10);
      return Number.isInteger(code) &&
        code >= 0 &&
        code <= MAX_UNICODE_CODE_POINT
        ? String.fromCodePoint(code)
        : entity;
    })
    .replace(
      /&(\w+);/g,
      (m, name: string) => ENTITIES[name.toLowerCase()] ?? m
    );
