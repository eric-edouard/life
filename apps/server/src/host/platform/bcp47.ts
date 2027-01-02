/** Validates a BCP-47 language tag (pure, OS-neutral). */
export const isValidBcp47Tag = (tag: string) =>
  /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/u.test(tag);
