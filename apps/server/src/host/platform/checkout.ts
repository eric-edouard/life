import { z } from "zod";

import { clock } from "../../core/clock";
import { notDone } from "../../core/refused";
import { Purchase } from "../../memory/asks/needs";
import type { Send } from "./browser-pipe";
import { checkoutHasCard } from "./card-field";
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
const shown=e=>e?.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
const visible=e=>{
 if(!shown(e))return false;
 e.scrollIntoView({behavior:"instant",block:"center",inline:"center"});
 const {x,y,width,height}=e.getBoundingClientRect();
 return width>1 && height>1 && e.contains(document.elementFromPoint(x+width/2,y+height/2));
};

`;
const amountsInText =
  /(?:\b[A-Z]{3}|\p{Sc})\s*\d[\d.,]*|\d[\d.,]*\s*(?:[A-Z]{3}|\p{Sc})/gu;
const READ = String.raw`
 const at=p=>document.evaluate(p,document,null,XPathResult.FIRST_ORDERED_NODE_TYPE,null).singleNodeValue;
 const button=at(path),row=at(rowPath);
 if(!(button instanceof HTMLButtonElement) || !visible(row) || !visible(button) || row.contains(button) || row.querySelector("li,tr,[role=row],[role=listitem]"))return false;
 const price=/\p{Sc}|\d\s*[A-Z]{3}\b|\b[A-Z]{3}\s*\d/u;
 const clean=s=>s.replace(/\s+/gu," ").trim();
 const text=e=>clean(e.innerText);
 const orderLine=text(row);
 let item=row.closest("li,tr,[role=listitem],[role=row]")??row;
 if(item===row && !row.matches("li,tr,[role=listitem],[role=row]")){
   while(!price.test(text(item)) && item.parentElement)item=item.parentElement;
   if(item.contains(button)||item.querySelector("li,tr,[role=listitem],[role=row]"))return false;
 }
 if(!item.parentElement)return false;
 for(const other of item.parentElement.children){
   if(other===item || !(other instanceof HTMLElement) || !shown(other))continue;
   if(text(other)===text(item) || text(other)===orderLine || price.test(text(other)))return false;
 }
 const total=/^(?:total(?:e)?|grand total|order total|amount due|montant total|gesamt(?:betrag|summe)?|endbetrag|importe total)\b/iu;
 const expected=clean(need.total);
 const labelled=e=>e instanceof HTMLElement && shown(e) && total.test(text(e)) && price.test(text(e));
 let found=false;
 for(const el of document.querySelectorAll("body *")){
   if(!labelled(el) || [...el.children].some(labelled))continue;
   const words=text(el);
   if(!words.endsWith(expected) || /[\d\p{Sc}]/u.test(words.slice(0,-expected.length)))return false;
   found=true;
 }
 const page=document.body.innerText;
 // Line-by-line price evidence cannot prove a split currency or grouped digits.
 if(!price.test(text(button)) && /(?:\b[A-Z]{3}|\p{Sc})\s*\n\s*\d|\d\s*\n\s*(?:[A-Z]{3}\b|\p{Sc})|\d[ \u00a0\u202f]\d{3}\b/u.test(page))return false;
 const amounts=page.split(/\n/).map(s=>s.trim()).filter(s=>price.test(s));
 return {address:location.href,document:performance.timeOrigin,button:text(button),amounts,orderLine,found};
`;
const frames = `const foreign=()=>[...document.querySelectorAll("iframe")].filter(f=>f.src&&new URL(f.src,location.href).origin!==location.origin&&visible(f));`;
const evidence = (
  need: Purchase,
  path: string,
  rowPath: string,
  click = false
) => `(()=>{
 const path=${JSON.stringify(path)},rowPath=${JSON.stringify(rowPath)},need=${JSON.stringify({ total: need.total, button: need.button })};
 ${VISIBLE}
 const read=()=>{${READ}};
 const actual=read();
 if(!actual)return false;
 const button=document.evaluate(path,document,null,XPathResult.FIRST_ORDERED_NODE_TYPE,null).singleNodeValue;
 ${
   need.checkout
     ? `const expected=${JSON.stringify([need.checkout.address, need.checkout.document, need.checkout.button, need.checkout.amounts, need.checkout.orderLine])};
 if(!actual.found && !/[0-9]/.test(actual.button))return false;
 if(button!==globalThis.buttons?.get(need.button) || JSON.stringify([actual.address,actual.document,actual.button,actual.amounts,actual.orderLine])!==JSON.stringify(expected))return false;
 ${
   click
     ? `if(button.matches(":disabled,[aria-disabled=true]") || button.closest("[inert]"))return "waiting";
 ${frames} globalThis.payButton=button;globalThis.beforePay=new Map(foreign().map(f=>[f,f.src]));if(!visible(button))return false;button.click();`
     : ""
 }
 return true;`
     : `globalThis.buttons??=new Map();if(!globalThis.buttons.has(need.button))globalThis.buttons.set(need.button,button);return actual;`
 }
})()`;

const Evidence = Purchase.shape.checkout
  .unwrap()
  .omit({
    earlierTotal: true,
    seller: true,
    path: true,
    rowPath: true,
    picture: true,
  })
  .extend({ found: z.boolean() });
const bad = () =>
  notDone("I couldn’t verify the checkout. Check it on your computer.");
export async function readCheckout(
  b: CheckoutBrowser,
  need: Purchase,
  path: string,
  rowPath: string
) {
  if (need.checkout || !matchesPrice(need.total, need)) throw bad();
  const read = Evidence.safeParse(
    await inShop(b, evidence(need, path, rowPath))
  );
  if (!read.success) throw bad();
  const { found, ...data } = read.data;
  let rest = data.orderLine;
  for (const word of [need.item, need.variant, need.quantity]) {
    if (word === undefined) continue;
    if (word === need.quantity) rest = rest.replace(amountsInText, " ");
    const at = rest.indexOf(word);
    if (
      at === -1 ||
      /[\p{L}\p{N}]/u.test(rest[at - 1] ?? "") ||
      /[\p{L}\p{N}]/u.test(rest[at + word.length] ?? "")
    )
      throw bad();
    rest = rest.replace(word, " ");
  }
  const { address, button } = data;
  const seller = sellerOf(address, b.shopping.local);
  if (/[\d\p{Sc}]/u.test(button)) {
    const prices = button.match(amountsInText);
    const [one, ...more] = prices ?? [];
    if (
      one === undefined ||
      more.length ||
      !matchesPrice(one, need) ||
      /[\d\p{Sc}]/u.test(button.replace(one, ""))
    )
      throw bad();
  } else {
    if (!found) throw bad();
    for (const line of data.amounts) {
      for (const amount of line.match(amountsInText) ?? []) {
        const parsed = PRICE.exec(amount)?.groups;
        if (
          !parsed ||
          Number(parsed.units + (parsed.cents ?? "00")) > need.amount
        )
          throw bad();
      }
    }
  }
  // Mask entire controls and embedded documents, including their placeholders and cross-origin fields.
  try {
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
        checkout: { ...data, path, rowPath, picture, seller },
      });
      await checkCheckout(b, result);
      return result;
    } finally {
      await inShop(b, "globalThis.mask?.remove();true");
    }
  } finally {
    await b.send(
      "Emulation.setFocusEmulationEnabled",
      { enabled: false },
      b.shopping.sessionId,
      2000
    );
  }
}
export async function checkCheckout(
  b: CheckoutBrowser,
  need: Purchase,
  click = false,
  mayClick: () => Promise<boolean> = () => Promise.resolve(true)
) {
  if (!need.checkout) throw bad();
  const until = clock().getTime() + 4000;
  for (;;) {
    if (click && !(await mayClick())) throw bad();
    const result = inShop(
      b,
      evidence(need, need.checkout.path, need.checkout.rowPath, click)
    );
    if (click) b.shopping.afterClick(result);
    const state = await result;
    if (b.shopping.isBlocked()) throw bad();
    if (state === true) return;
    if (state !== "waiting" || clock().getTime() >= until) throw bad();
    await Bun.sleep(200);
  }
}

/** A shop's own words that the order went through, read in its page. */
const PAID =
  /(?:order (?:has been |is )?confirmed|payment (?:was |is )?successful|thank you for your order|commande (?:a (?:bien )?été |est )?(?:confirmée|enregistrée)|paiement réussi|bestellung (?:wurde )?bestätigt|zahlung erfolgreich|pedido confirmado|pago realizado|ordine confermato|pagamento riuscito)/iu;

export async function readReceipt(
  b: CheckoutBrowser,
  need: Purchase
): Promise<{ outcome: "paid" | "bankCheck" | "unknown" }> {
  if (!need.checkout || b.shopping.isBlocked()) throw bad();
  if (b.shopping.atBank()) return { outcome: "bankCheck" };
  const result = await inShop(
    b,
    String.raw`(()=>{
    if(location.origin!==${JSON.stringify(new URL(need.checkout.address).origin)})return "bankCheck";
    ${VISIBLE}
    ${frames}
    if(foreign().some(f=>globalThis.beforePay?.get(f)!==f.src))return "bankCheck";
    const text=document.body.innerText.replace(/\s+/gu," ");
    const failed=/(?:pending|awaiting|verification|outstanding|en attente|vérification|ausstehend|pendiente|in attesa|fail(?:ed|ure)?|refused|declined|unsuccessful|not confirmed|not successful|not processed|not paid|cancelled|error|refus[ée]|échou|échec|erreur|annulée?s?(?!\p{L})|pas été|fehlgeschlagen|abgelehnt|nicht bestätigt|rechazad|fallid|no se ha|rifiutat|fallit|non confermat)/iu;
    if(failed.test(text) || globalThis.payButton?.isConnected || [...document.querySelectorAll("button")].some(b=>b.innerText.trim()===${JSON.stringify(need.checkout.button)}))return "unknown";
    const paid=${PAID};
    return [...document.querySelectorAll("body *")].some(e=>e instanceof HTMLElement && [...e.childNodes].some(n=>n.nodeType===Node.TEXT_NODE && paid.test(n.textContent)) && visible(e))?"paid":"unknown";
  })()`
  );
  if (
    result === "paid" &&
    (await checkoutHasCard(
      b.send,
      new URL(need.checkout.address).origin,
      b.shopping.local
    ))
  )
    return { outcome: "unknown" };
  return {
    outcome: result === "paid" || result === "bankCheck" ? result : "unknown",
  };
}
