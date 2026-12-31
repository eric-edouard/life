import { z } from "zod";

import { notDone } from "../../core/refused";
import { Purchase } from "../../memory/asks/needs";
import type { Send } from "./browser-pipe";
import type { CardPart } from "./card-field";
import { sellerOf, type ShoppingPages } from "./shopping-pages";

const ISO = new Set(Intl.supportedValuesOf("currency"));
const PRICE =
  /^(?:(?<before>[A-Z]{3}|€)\s*)?(?<units>0|[1-9]\d*)(?:[.,](?<cents>\d{2}))?(?:\s*(?<after>[A-Z]{3}|€))?$/u;
/** Refuse grouping and ambiguous symbols. Compare digit strings, never floating point prices. */
export function matchesPrice(
  text: string,
  { amount, currency }: Pick<Purchase, "amount" | "currency">
) {
  const g = PRICE.exec(text)?.groups;
  if (
    !g ||
    Boolean(g.before) === Boolean(g.after) ||
    !ISO.has(currency) ||
    currency === "XXX" ||
    currency === "XTS" ||
    !Number.isSafeInteger(amount) ||
    amount <= 0
  )
    return false;
  const unit = g.before ?? g.after;
  return (
    (unit === "€" ? "EUR" : unit) === currency &&
    new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits === 2 &&
    Number(g.units + (g.cents ?? "00")) === amount
  );
}

export type CheckoutBrowser = { send: Send; shopping: ShoppingPages };
const World = z.object({ executionContextId: z.number() });
const Result = z.object({ result: z.object({ value: z.unknown() }) });
/** Nothing from the page's JS world is trusted, including its implementations of DOM methods. */
export async function inShop(
  { send, shopping }: CheckoutBrowser,
  expression: string
) {
  if (shopping.isBlocked()) throw notDone("The checkout left the shop.");
  const { sessionId, frameId } = shopping;
  const { executionContextId: contextId } = World.parse(
    await send(
      "Page.createIsolatedWorld",
      { frameId, worldName: "life-checkout" },
      sessionId,
      2000
    )
  );
  return Result.parse(
    await send(
      "Runtime.evaluate",
      { contextId, expression, returnByValue: true, timeout: 1500 },
      sessionId,
      2500
    )
  ).result.value;
}
const VISIBLE = String.raw`
const visible=e=>{
 if(!e?.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false;
 const {x,y,width,height}=e.getBoundingClientRect();
 return width>1 && height>1 && e.contains(document.elementFromPoint(x+width/2,y+height/2));
};
const lines=[...document.querySelectorAll("body *")].filter(e=>e instanceof HTMLElement && visible(e));
`;
const READ = String.raw`
 const button=document.evaluate(path,document,null,XPathResult.FIRST_ORDERED_NODE_TYPE,null).singleNodeValue;
 if(!(button instanceof HTMLButtonElement) || !visible(button) || button.matches(":disabled,[aria-disabled=true]") || button.closest("[inert]"))return false;
 const rows=lines.filter(e=>e.matches("li,tr,[role=row],[role=listitem]") && e.innerText.trim()===need.orderLine);
 if(rows.length!==1)return false;
 const totals=lines.filter(e=>e.innerText.trim()===need.total && !button.contains(e) && !e.closest("button"));
 if(!totals.some(e=>/^(?:(?:grand |order )?total|amount due)\s*:?$/i.test(e.previousElementSibling?.innerText.trim()??"") || /^(?:(?:grand |order )?total|amount due)\s*:?$/i.test(e.parentElement.innerText.replace(need.total,"").trim())))return false;
 const amounts=document.body.innerText.split(/\n/).map(s=>s.trim()).filter(s=>/\p{Sc}|\d\s*[A-Z]{3}\b|\b[A-Z]{3}\s*\d/u.test(s));
 return {address:location.href,document:performance.timeOrigin,button:button.innerText.trim(),amounts};
`;
const evidence = (need: Purchase, path: string, click = false) => `(()=>{
 const path=${JSON.stringify(path)},need=${JSON.stringify({ ...need, checkout: undefined })};
 ${VISIBLE}
 const read=()=>{${READ}};
 const actual=read();
 ${
   need.checkout
     ? `const expected=${JSON.stringify([need.checkout.address, need.checkout.document, need.checkout.button, need.checkout.amounts])};
 if(!actual || JSON.stringify([actual.address,actual.document,actual.button,actual.amounts])!==JSON.stringify(expected))return false;
 ${click ? "document.evaluate(path,document,null,XPathResult.FIRST_ORDERED_NODE_TYPE,null).singleNodeValue.click();" : ""}
 return true;`
     : "return actual;"
 }
})()`;

const Evidence = Purchase.shape.checkout
  .unwrap()
  .omit({ seller: true, path: true, picture: true });
const bad = () =>
  notDone("I couldn’t verify the checkout. Check it on your computer.");
export async function readCheckout(
  b: CheckoutBrowser,
  need: Purchase,
  path: string
) {
  if (need.checkout || !matchesPrice(need.total, need)) throw bad();
  let rest = need.orderLine;
  for (const word of [need.item, need.variant, need.quantity]) {
    if (word === undefined) continue;
    const at = rest.indexOf(word);
    if (
      at === -1 ||
      /[\p{L}\p{N}]/u.test(rest[at - 1] ?? "") ||
      /[\p{L}\p{N}]/u.test(rest[at + word.length] ?? "")
    )
      throw bad();
    rest = rest.replace(word, " ");
  }
  const read = Evidence.safeParse(await inShop(b, evidence(need, path)));
  if (!read.success) throw bad();
  const { address, button } = read.data;
  const seller = sellerOf(address, b.shopping.local);
  if (
    /[\d\p{Sc}]/u.test(button) &&
    !matchesPrice(button.replace(/^Pay\s+/iu, ""), need)
  )
    throw bad();
  // Mask entire controls and embedded documents, including their placeholders and cross-origin fields.
  await b.send(
    "Emulation.setFocusEmulationEnabled",
    { enabled: true },
    b.shopping.sessionId
  );
  const mask = await inShop(
    b,
    `(()=>{const s=document.createElement("style");s.textContent="input,textarea,select,iframe,[contenteditable]{visibility:hidden!important}";document.head.append(s);globalThis.mask=s;return !!s.sheet})()`
  );
  if (mask !== true) throw bad();
  try {
    await Bun.sleep(700);
    const { data: picture } = z.object({ data: z.string() }).parse(
      await b.send(
        "Page.captureScreenshot",
        {
          captureBeyondViewport: true,
          format: "jpeg",
          quality: 70,
        },
        b.shopping.sessionId,
        4000
      )
    );
    const result = Purchase.parse({
      ...need,
      checkout: { ...read.data, path, picture, seller },
    });
    await checkCheckout(b, result);
    return result;
  } finally {
    await inShop(b, "globalThis.mask?.remove();true");
  }
}
export async function checkCheckout(
  b: CheckoutBrowser,
  need: Purchase,
  click = false
) {
  if (
    !need.checkout ||
    (await inShop(b, evidence(need, need.checkout.path, click))) !== true ||
    b.shopping.isBlocked()
  )
    throw bad();
}

const Receipt = z.strictObject({
  outcome: z.enum(["paid", "bankCheck", "unknown"]),
  order: z
    .string()
    .regex(/^[A-Za-z0-9-]{4,40}$/u)
    .optional(),
});
export function safeReceipt(raw: unknown, parts: CardPart[]) {
  const parsed = Receipt.safeParse(raw);
  if (!parsed.success) return { outcome: "unknown" as const };
  const { order, outcome } = parsed.data;
  if (
    order === undefined ||
    parts.some(
      ({ value }) =>
        order.toLowerCase().includes(value.toLowerCase()) ||
        (value.replaceAll(/\D/gu, "") !== "" &&
          order.replaceAll(/\D/gu, "").includes(value.replaceAll(/\D/gu, "")))
    )
  )
    return { outcome };
  return { order, outcome };
}
export async function readReceipt(
  b: CheckoutBrowser,
  need: Purchase,
  parts: CardPart[]
) {
  if (!need.checkout) throw bad();
  const origin = new URL(need.checkout.address).origin;
  return safeReceipt(
    await inShop(
      b,
      `(()=>{
 if(location.origin!==${JSON.stringify(origin)})return null;
 ${VISIBLE}
 const words=lines.filter(e=>!e.childElementCount).map(e=>e.innerText.trim());
 if(words.some(t=>/^(?:approve|confirm) (?:this )?payment in your bank app[.!]?$/i.test(t)))return {outcome:"bankCheck"};
 if(words.includes(${JSON.stringify(need.total)}) || words.includes(${JSON.stringify(need.orderLine)}) || document.querySelector('form,iframe,input,button') || !words.some(t=>/^(?:order confirmed|payment successful|thank you for your order)[.!]?$/i.test(t)))return null;
 let order=words.map(t=>/^Order #([a-z0-9-]{4,40})$/i.exec(t)?.[1]).find(Boolean);
 const plain=s=>s.toLowerCase().replace(/[^a-z0-9]/g,"");
 if(order && ${JSON.stringify(parts.map((p) => p.value))}.some(v=>plain(order).includes(plain(v))))order=undefined;
 return {outcome:"paid",order};
 })()`
    ),
    parts
  );
}
