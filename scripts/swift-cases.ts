// The enums read by the design checks declare their cases before any methods.
const ASSOCIATED = /\([^)]*\)/g;
const CASES = /\bcase[ \t]+([a-z][\w \t,]*)/g;
const SEPARATORS = /[\s,]+/;

export const swiftCasesOf = (source: string, name: string) => {
  const body = new RegExp(`\\benum ${name}\\b[^{]*\\{([^}]*)`).exec(
    source
  )?.[1];
  return body === undefined
    ? undefined
    : [...body.replace(ASSOCIATED, "").matchAll(CASES)].flatMap(
        ([, names = ""]) => names.split(SEPARATORS).filter(Boolean)
      );
};
