import { z } from "zod";

import { notDone } from "../../core/refused";
import { Purchase } from "../../memory/asks/needs";
import type { Send } from "./browser-pipe";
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
// Exact labels only. Unknown priced siblings need the owner's eyes.
const labels = {
  total: [
    "total",
    "grand total",
    "order total",
    "amount due",
    "total à payer",
    "montant total",
    "total de la commande",
    "gesamt",
    "gesamtbetrag",
    "gesamtsumme",
    "endbetrag",
    "total del pedido",
    "importe total",
    "total a pagar",
    "totale",
    "totale ordine",
    "totale da pagare",
  ],
  fee: [
    "shipping",
    "delivery",
    "tax",
    "fees",
    "fee",
    "subtotal",
    "discount",
    "vat",
    "livraison",
    "frais de livraison",
    "frais",
    "tva",
    "sous-total",
    "remise",
    "réduction",
    "versand",
    "versandkosten",
    "gebühren",
    "rabatt",
    "zwischensumme",
    "mwst",
    "envío",
    "gastos de envío",
    "descuento",
    "impuestos",
    "iva",
    "spedizione",
    "consegna",
    "spese",
    "sconto",
    "subtotale",
  ],
  paid: [
    "order confirmed",
    "payment successful",
    "thank you for your order",
    "commande confirmée",
    "paiement réussi",
    "merci pour votre commande",
    "bestellung bestätigt",
    "zahlung erfolgreich",
    "vielen dank für ihre bestellung",
    "pedido confirmado",
    "pago realizado",
    "gracias por tu pedido",
    "ordine confermato",
    "pagamento riuscito",
    "grazie per il tuo ordine",
  ],
};
const READ = String.raw`
 const button=document.evaluate(path,document,null,XPathResult.FIRST_ORDERED_NODE_TYPE,null).singleNodeValue;
 if(!(button instanceof HTMLButtonElement) || !visible(button) || button.matches(":disabled,[aria-disabled=true]") || button.closest("[inert]"))return false;
 const text=e=>e.innerText.trim();
 const smallest=match=>lines.filter(e=>match(e)&&![...e.children].some(child=>child instanceof HTMLElement&&match(child)));
 const rows=smallest(e=>text(e)===need.orderLine);
 if(rows.length!==1)return false;
 const price=/\p{Sc}|\d\s*[A-Z]{3}\b|\b[A-Z]{3}\s*\d/u;
 const label=s=>s.trim().replace(/\s*[:]$/,"").toLowerCase();
 const totals=${JSON.stringify(labels.total)},fees=${JSON.stringify(labels.fee)};
 let found=false;
 const money=/^(.*?)(?:\s*[:\-]?\s*)((?:[A-Z]{3}|\p{Sc})\s*\d[\d.,]*|\d[\d.,]*\s*(?:[A-Z]{3}|\p{Sc}))$/u;
 for(const el of smallest(e=>totals.some(t=>text(e).toLowerCase().startsWith(t))&&price.test(text(e)))){
   const m=money.exec(text(el));
   if(!m || !totals.includes(label(m[1])) || m[2]!==need.total)return false;
   found=true;
 }
 if(!found)return false;
 for(const el of lines){
   if(totals.includes(label(text(el))) && el.nextElementSibling && price.test(text(el.nextElementSibling)) && text(el.nextElementSibling)!==need.total)return false;
 }
 let row=rows[0];
 while(row.parentElement && text(row.parentElement)===need.orderLine)row=row.parentElement;
 if(!row.parentElement)return false;
 for(const other of row.parentElement.children){
   if(other===row || other===button || other.contains(button) || !(other instanceof HTMLElement) || !other.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))continue;
   const words=text(other);
   if(!price.test(words))continue;
   const m=money.exec(words);
   if(!m || ![...totals,...fees].includes(label(m[1])))return false;
 }
 const amounts=document.body.innerText.split(/\n/).map(s=>s.trim()).filter(s=>price.test(s));
 return {address:location.href,document:performance.timeOrigin,button:button.innerText.trim(),amounts};
`;
const frames = `const foreign=()=>[...document.querySelectorAll("iframe")].filter(f=>visible(f)&&f.src&&new URL(f.src,location.href).origin!==location.origin);`;
const evidence = (need: Purchase, path: string, click = false) => `(()=>{
 const path=${JSON.stringify(path)},need=${JSON.stringify({ ...need, checkout: undefined })};
 ${VISIBLE}
 const read=()=>{${READ}};
 const actual=read();
 ${
   need.checkout
     ? `const expected=${JSON.stringify([need.checkout.address, need.checkout.document, need.checkout.button, need.checkout.amounts])};
 if(!actual || JSON.stringify([actual.address,actual.document,actual.button,actual.amounts])!==JSON.stringify(expected))return false;
 ${click ? `${frames} globalThis.beforePay=new Map(foreign().map(f=>[f,f.src]));document.evaluate(path,document,null,XPathResult.FIRST_ORDERED_NODE_TYPE,null).singleNodeValue.click();` : ""}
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
  if (/[\d\p{Sc}]/u.test(button)) {
    const prices = button.match(
      /(?:[A-Z]{3}|\p{Sc})\s*\d[\d.,]*|\d[\d.,]*\s*(?:[A-Z]{3}|\p{Sc})/gu
    );
    const [one, ...more] = prices ?? [];
    if (
      one === undefined ||
      more.length ||
      !matchesPrice(one, need) ||
      /[\d\p{Sc}]/u.test(button.replace(one, ""))
    )
      throw bad();
  }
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
  if (!need.checkout) throw bad();
  const result = inShop(b, evidence(need, need.checkout.path, click));
  if (click) b.shopping.afterClick(result);
  if ((await result) !== true || b.shopping.isBlocked()) throw bad();
}

export async function readReceipt(
  b: CheckoutBrowser,
  need: Purchase
): Promise<{ outcome: "paid" | "bankCheck" | "unknown" }> {
  if (!need.checkout || b.shopping.isBlocked()) throw bad();
  if (b.shopping.atBank()) return { outcome: "bankCheck" };
  const result = await inShop(
    b,
    `(()=>{
    if(location.origin!==${JSON.stringify(new URL(need.checkout.address).origin)})return "bankCheck";
    ${VISIBLE}
    ${frames}
    if(foreign().some(f=>globalThis.beforePay?.get(f)!==f.src))return "bankCheck";
    const words=lines.filter(e=>!e.childElementCount).map(e=>e.innerText.trim());
    if(words.includes(${JSON.stringify(need.total)}) || words.includes(${JSON.stringify(need.orderLine)}) || document.querySelector("form,input,button") || !words.some(w=>${JSON.stringify(labels.paid)}.includes(w.toLowerCase().replace(/[.!]$/,"").trim())))return "unknown";
    return "paid";
  })()`
  );
  return {
    outcome: result === "paid" || result === "bankCheck" ? result : "unknown",
  };
}
