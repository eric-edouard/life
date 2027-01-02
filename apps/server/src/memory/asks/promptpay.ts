// A payee's PromptPay code read for what it asks: Life works out the amount once, here, and sends the phone its words.

const FOUR_DIGITS = /^\d{4}$/;
/** Whole baht, at most two decimals: never a sign, an exponent or a third decimal. */
const BAHT = /^\d+(\.\d{1,2})?$/;

/** An EMV code's fields by tag: each two digits of tag, two of length, then exactly that many characters, to the end; undefined when any part is not. */
function emvFieldsOf(text: string): Map<string, string> | undefined {
  const fields = new Map<string, string>();
  let rest = text;
  while (rest) {
    const head = rest.slice(0, 4);
    if (!FOUR_DIGITS.test(head)) {
      return undefined;
    }
    const length = Number(head.slice(2));
    const value = rest.slice(4, 4 + length);
    if (value.length !== length) {
      return undefined;
    }
    fields.set(head.slice(0, 2), value);
    rest = rest.slice(4 + length);
  }
  return fields;
}

/**
 * The baht a PromptPay code asks (Bank of Thailand's EMV QR: tag 29 a credit transfer, its tag 00 `A000000677010111`,
 * or tag 30 a bill payment, `A000000677010112`; tag 53 the currency 764; tag 54 the amount in whole satang at most):
 * undefined for any other code, one that asks no amount, or text that is not a whole, well-formed EMV code.
 */
export function promptPayBahtOf(payload: string): number | undefined {
  const fields = emvFieldsOf(payload);
  const aidOf = (tag: string) => {
    const inner = fields?.get(tag);
    return inner === undefined ? undefined : emvFieldsOf(inner)?.get("00");
  };
  const isPromptPay =
    aidOf("29") === "A000000677010111" || aidOf("30") === "A000000677010112";
  const amount = fields?.get("54");
  if (
    !(
      isPromptPay &&
      fields?.get("53") === "764" &&
      typeof amount === "string" &&
      amount !== "" &&
      BAHT.test(amount)
    )
  ) {
    return undefined;
  }
  const value = Number(amount);
  return value > 0 ? value : undefined;
}
