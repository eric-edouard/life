import { sha256Hasher } from "../../core/hash";

// Pure recursive-descent expression parser/validator and single reviewed, zero-network, zero-eval interactive runtime
// for declarative standalone HTML artifacts (`data-calc`, `data-show`, `data-set`, `data-step`, `data-reset`).

const SAFE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/u;
const SAFE_STEP = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([+-]?\d+(?:\.\d+)?)$/u;
const MAX_EXPR_CHARS = 512;
const MAX_EXPR_DEPTH = 16;

const INTERACTIVE_FUNCTIONS = new Set([
  "abs",
  "ceil",
  "clamp",
  "floor",
  "max",
  "min",
  "pow",
  "round",
  "sqrt",
  "sum",
]);

export class ArtifactRejectedError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "ArtifactRejectedError";
  }
}

type ExprToken =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "id"; value: string }
  | { kind: "op"; value: string };

export type ExprValue = number | string | boolean;

const TWO_CHAR_OPS = new Set(["==", "!=", "<=", ">=", "&&", "||"]);
const ONE_CHAR_OPS = "+-*/%<>!?:(),";

const isDigit = (ch: string): boolean => ch >= "0" && ch <= "9";
const isIdentStart = (ch: string): boolean =>
  (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_";
const isIdentChar = (ch: string): boolean => isIdentStart(ch) || isDigit(ch);
const isExprSpace = (ch: string): boolean =>
  ch === " " || ch === "\t" || ch === "\n" || ch === "\r";

const readNumberToken = (
  raw: string,
  start: number
): { next: number; token: ExprToken } => {
  let i = start;
  let dot = false;
  while (i < raw.length) {
    const c = raw[i] ?? "";
    if (isDigit(c)) {
      i += 1;
    } else if (c === "." && !dot) {
      dot = true;
      i += 1;
    } else {
      break;
    }
  }
  const num = Number(raw.slice(start, i));
  if (!Number.isFinite(num)) {
    throw new ArtifactRejectedError(
      "invalid_interactive_expr",
      "Invalid number in interactive expression."
    );
  }
  return { next: i, token: { kind: "num", value: num } };
};

const readStringToken = (
  raw: string,
  openQuote: number
): { next: number; token: ExprToken } => {
  let i = openQuote + 1;
  const start = i;
  while (i < raw.length && raw[i] !== "'") {
    if (raw[i] === "\\") {
      throw new ArtifactRejectedError(
        "invalid_interactive_expr",
        "Backslash escapes are not supported in interactive string literals."
      );
    }
    i += 1;
  }
  if (i >= raw.length) {
    throw new ArtifactRejectedError(
      "invalid_interactive_expr",
      "Unterminated string literal in interactive expression."
    );
  }
  return { next: i + 1, token: { kind: "str", value: raw.slice(start, i) } };
};

const readIdentToken = (
  raw: string,
  start: number
): { next: number; token: ExprToken } => {
  let i = start;
  while (i < raw.length && isIdentChar(raw[i] ?? "")) {
    i += 1;
  }
  return { next: i, token: { kind: "id", value: raw.slice(start, i) } };
};

const readNextToken = (
  raw: string,
  i: number
): { next: number; token: ExprToken } => {
  const ch = raw[i] ?? "";
  if (isDigit(ch)) {
    return readNumberToken(raw, i);
  }
  if (ch === "'") {
    return readStringToken(raw, i);
  }
  if (isIdentStart(ch)) {
    return readIdentToken(raw, i);
  }
  const two = raw.slice(i, i + 2);
  if (TWO_CHAR_OPS.has(two)) {
    return { next: i + 2, token: { kind: "op", value: two } };
  }
  if (ONE_CHAR_OPS.includes(ch)) {
    return { next: i + 1, token: { kind: "op", value: ch } };
  }
  throw new ArtifactRejectedError(
    "invalid_interactive_expr",
    `Disallowed character "${ch}" in interactive expression.`
  );
};

function tokenizeExpr(raw: string): ExprToken[] {
  if (raw.length === 0 || raw.length > MAX_EXPR_CHARS) {
    throw new ArtifactRejectedError(
      "invalid_interactive_expr",
      "Interactive expression is empty or exceeds size limit."
    );
  }
  const tokens: ExprToken[] = [];
  let i = 0;
  while (i < raw.length) {
    if (isExprSpace(raw[i] ?? "")) {
      i += 1;
      continue;
    }
    const read = readNextToken(raw, i);
    tokens.push(read.token);
    i = read.next;
  }
  if (tokens.length === 0) {
    throw new ArtifactRejectedError(
      "invalid_interactive_expr",
      "Interactive expression is empty."
    );
  }
  return tokens;
}

const toNum = (v: ExprValue): number => {
  if (typeof v === "number") {
    return v;
  }
  if (typeof v === "boolean") {
    return v ? 1 : 0;
  }
  const n = Number(v);
  return v.trim() !== "" && Number.isFinite(n) ? n : Number.NaN;
};

const toBool = (v: ExprValue): boolean =>
  typeof v === "number" ? Number.isFinite(v) && v !== 0 : Boolean(v);

const roundMathFn = (nums: number[]): number => {
  const [a, b] = nums;
  if (nums.length === 1 && a !== undefined) {
    return Math.round(a);
  }
  if (nums.length === 2 && a !== undefined && b !== undefined) {
    const d = Math.min(6, Math.max(0, Math.trunc(b)));
    const factor = 10 ** d;
    return Math.round(a * factor) / factor;
  }
  return Number.NaN;
};

const MATH_FNS: Record<string, (nums: number[]) => number> = {
  abs: ([a, ...rest]) =>
    rest.length === 0 && a !== undefined ? Math.abs(a) : Number.NaN,
  ceil: ([a, ...rest]) =>
    rest.length === 0 && a !== undefined ? Math.ceil(a) : Number.NaN,
  clamp: ([a, b, c, ...rest]) =>
    rest.length === 0 && a !== undefined && b !== undefined && c !== undefined
      ? Math.min(c, Math.max(b, a))
      : Number.NaN,
  floor: ([a, ...rest]) =>
    rest.length === 0 && a !== undefined ? Math.floor(a) : Number.NaN,
  max: (nums) => (nums.length >= 1 ? Math.max(...nums) : Number.NaN),
  min: (nums) => (nums.length >= 1 ? Math.min(...nums) : Number.NaN),
  pow: ([a, b, ...rest]) =>
    rest.length === 0 && a !== undefined && b !== undefined
      ? a ** b
      : Number.NaN,
  round: roundMathFn,
  sqrt: ([a, ...rest]) =>
    rest.length === 0 && a !== undefined && a >= 0 ? Math.sqrt(a) : Number.NaN,
  sum: (nums) => nums.reduce((acc, n) => acc + n, 0),
};

function callMathFn(name: string, args: ExprValue[]): number {
  const nums = args.map(toNum);
  if (nums.some((n) => !Number.isFinite(n))) {
    return Number.NaN;
  }
  const fn = Object.hasOwn(MATH_FNS, name) ? MATH_FNS[name] : undefined;
  return fn ? fn(nums) : Number.NaN;
}

/**
 * Pure deterministic evaluator for reviewed declarative artifact expressions (`data-calc`, `data-show`).
 * Validates syntax, nesting depth and allowlisted math functions fail-closed; never uses `eval` or global scope.
 */
export function evaluateInteractiveExpression(
  expr: string,
  vars: Readonly<Record<string, ExprValue>> = {}
): ExprValue {
  const tokens = tokenizeExpr(expr);
  let pos = 0;
  let depth = 0;

  const peek = () => tokens[pos];
  const eatOp = (op: string) => {
    const t = peek();
    if (t?.kind === "op" && t.value === op) {
      pos += 1;
      return true;
    }
    return false;
  };
  const enter = () => {
    depth += 1;
    if (depth > MAX_EXPR_DEPTH) {
      throw new ArtifactRejectedError(
        "invalid_interactive_expr",
        "Interactive expression exceeds maximum nesting depth."
      );
    }
  };
  const leave = () => {
    depth -= 1;
  };

  const parseExpr = (): ExprValue => parseTernary();
  const parseTernary = (): ExprValue => {
    const cond = parseOr();
    if (!eatOp("?")) {
      return cond;
    }
    enter();
    const whenTrue = parseExpr();
    if (!eatOp(":")) {
      throw new ArtifactRejectedError(
        "invalid_interactive_expr",
        "Expected ':' in conditional expression."
      );
    }
    const whenFalse = parseExpr();
    leave();
    return toBool(cond) ? whenTrue : whenFalse;
  };
  const parseOr = (): ExprValue => {
    let left = parseAnd();
    while (eatOp("||")) {
      const right = parseAnd();
      left = toBool(left) || toBool(right);
    }
    return left;
  };
  const parseAnd = (): ExprValue => {
    let left = parseEq();
    while (eatOp("&&")) {
      const right = parseEq();
      left = toBool(left) && toBool(right);
    }
    return left;
  };
  const parseEq = (): ExprValue => {
    let left = parseRel();
    for (;;) {
      if (eatOp("==")) {
        left = left === parseRel();
      } else if (eatOp("!=")) {
        left = left !== parseRel();
      } else {
        return left;
      }
    }
  };
  const parseRel = (): ExprValue => {
    let left = parseAdd();
    for (;;) {
      if (eatOp("<")) {
        left = toNum(left) < toNum(parseAdd());
      } else if (eatOp("<=")) {
        left = toNum(left) <= toNum(parseAdd());
      } else if (eatOp(">")) {
        left = toNum(left) > toNum(parseAdd());
      } else if (eatOp(">=")) {
        left = toNum(left) >= toNum(parseAdd());
      } else {
        return left;
      }
    }
  };
  const parseAdd = (): ExprValue => {
    let left = parseMul();
    for (;;) {
      if (eatOp("+")) {
        left = toNum(left) + toNum(parseMul());
      } else if (eatOp("-")) {
        left = toNum(left) - toNum(parseMul());
      } else {
        return left;
      }
    }
  };
  const parseMul = (): ExprValue => {
    let left = parseUnary();
    for (;;) {
      if (eatOp("*")) {
        left = toNum(left) * toNum(parseUnary());
      } else if (eatOp("/")) {
        const d = toNum(parseUnary());
        left = d === 0 ? Number.NaN : toNum(left) / d;
      } else if (eatOp("%")) {
        const d = toNum(parseUnary());
        left = d === 0 ? Number.NaN : toNum(left) % d;
      } else {
        return left;
      }
    }
  };
  const parseUnary = (): ExprValue => {
    if (eatOp("-")) {
      enter();
      const v = -toNum(parseUnary());
      leave();
      return v;
    }
    if (eatOp("+")) {
      enter();
      const v = toNum(parseUnary());
      leave();
      return v;
    }
    if (eatOp("!")) {
      enter();
      const v = !toBool(parseUnary());
      leave();
      return v;
    }
    return parsePrimary();
  };
  const parseCallArgs = (): ExprValue[] => {
    enter();
    const args: ExprValue[] = [];
    if (!eatOp(")")) {
      do {
        args.push(parseExpr());
      } while (eatOp(","));
      if (!eatOp(")")) {
        throw new ArtifactRejectedError(
          "invalid_interactive_expr",
          "Expected ')' after function arguments."
        );
      }
    }
    leave();
    return args;
  };
  const parseIdentPrimary = (name: string): ExprValue => {
    if (name === "true") {
      return true;
    }
    if (name === "false") {
      return false;
    }
    if (eatOp("(")) {
      if (!INTERACTIVE_FUNCTIONS.has(name)) {
        throw new ArtifactRejectedError(
          "invalid_interactive_expr",
          `Disallowed function "${name}" in interactive expression.`
        );
      }
      return callMathFn(name, parseCallArgs());
    }
    return Object.hasOwn(vars, name) ? (vars[name] ?? Number.NaN) : Number.NaN;
  };
  const parsePrimary = (): ExprValue => {
    const t = peek();
    if (!t) {
      throw new ArtifactRejectedError(
        "invalid_interactive_expr",
        "Unexpected end of interactive expression."
      );
    }
    if (t.kind === "num" || t.kind === "str") {
      pos += 1;
      return t.value;
    }
    if (t.kind === "id") {
      pos += 1;
      return parseIdentPrimary(t.value);
    }
    if (eatOp("(")) {
      enter();
      const v = parseExpr();
      if (!eatOp(")")) {
        throw new ArtifactRejectedError(
          "invalid_interactive_expr",
          "Expected closing ')' in interactive expression."
        );
      }
      leave();
      return v;
    }
    throw new ArtifactRejectedError(
      "invalid_interactive_expr",
      "Unexpected token in interactive expression."
    );
  };

  const result = parseExpr();
  if (pos !== tokens.length) {
    throw new ArtifactRejectedError(
      "invalid_interactive_expr",
      "Unexpected trailing tokens in interactive expression."
    );
  }
  return result;
}

/** Validates `data-set="a=1; b='split'"` preset assignments at compile time. */
export function validateDataSetAttr(raw: string): void {
  const parts = raw
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.length > 16) {
    throw new ArtifactRejectedError(
      "invalid_interactive_expr",
      "data-set must contain 1 to 16 name=value assignments."
    );
  }
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) {
      throw new ArtifactRejectedError(
        "invalid_interactive_expr",
        "Invalid data-set assignment (expected name=value)."
      );
    }
    const name = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!SAFE_IDENT.test(name) || val.length === 0 || val.length > 80) {
      throw new ArtifactRejectedError(
        "invalid_interactive_expr",
        `Invalid data-set entry "${part.slice(0, 40)}".`
      );
    }
  }
}

/** Validates `data-step="people:+1"` button stepper attributes at compile time. */
export function validateDataStepAttr(raw: string): void {
  if (!SAFE_STEP.test(raw)) {
    throw new ArtifactRejectedError(
      "invalid_interactive_expr",
      `Invalid data-step attribute "${raw.slice(0, 40)}" (expected name:+/-number).`
    );
  }
}

/**
 * Single reviewed, deterministic, zero-network, zero-eval interactive runtime for declarative `data-calc` /
 * `data-show` / `data-set` / `data-step` / `data-reset` components. Uses only `textContent`, `hidden` and form
 * control values; locked by SHA-256 CSP on desktop and injected via `WKUserScript` (`.defaultClient`) on iOS.
 */
export const REVIEWED_INTERACTIVE_RUNTIME_JS = `(() => {
  if (document.documentElement.dataset.lifeCalcBound === "1") return;
  const targets = document.querySelectorAll("[data-calc],[data-show],[data-set],[data-step],[data-reset]");
  if (!targets.length) return;
  document.documentElement.dataset.lifeCalcBound = "1";
  const FNS = {
    abs: (a) => a.length === 1 ? Math.abs(a[0]) : NaN,
    ceil: (a) => a.length === 1 ? Math.ceil(a[0]) : NaN,
    floor: (a) => a.length === 1 ? Math.floor(a[0]) : NaN,
    sqrt: (a) => a.length === 1 && a[0] >= 0 ? Math.sqrt(a[0]) : NaN,
    pow: (a) => a.length === 2 ? Math.pow(a[0], a[1]) : NaN,
    min: (a) => a.length ? Math.min(...a) : NaN,
    max: (a) => a.length ? Math.max(...a) : NaN,
    sum: (a) => a.reduce((x, y) => x + y, 0),
    clamp: (a) => a.length === 3 ? Math.min(a[2], Math.max(a[1], a[0])) : NaN,
    round: (a) => {
      if (a.length === 1) return Math.round(a[0]);
      if (a.length === 2) { const d = Math.min(6, Math.max(0, Math.trunc(a[1]))); const f = Math.pow(10, d); return Math.round(a[0] * f) / f; }
      return NaN;
    }
  };
  const toNum = (v) => typeof v === "number" ? v : typeof v === "boolean" ? (v ? 1 : 0) : (String(v).trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN);
  const toBool = (v) => typeof v === "number" ? (Number.isFinite(v) && v !== 0) : Boolean(v);
  function tokenize(s) {
    if (!s || s.length > 512) return null;
    const out = []; let i = 0;
    while (i < s.length) {
      const c = s[i];
      if (c === " " || c === "\\t" || c === "\\n" || c === "\\r") { i++; continue; }
      if (c >= "0" && c <= "9") {
        let j = i, dot = false;
        while (j < s.length && ((s[j] >= "0" && s[j] <= "9") || (s[j] === "." && !dot))) { if (s[j] === ".") dot = true; j++; }
        out.push({ k: "n", v: Number(s.slice(i, j)) }); i = j; continue;
      }
      if (c === "'") {
        let j = i + 1; while (j < s.length && s[j] !== "'") { if (s[j] === "\\\\") return null; j++; }
        if (j >= s.length) return null;
        out.push({ k: "s", v: s.slice(i + 1, j) }); i = j + 1; continue;
      }
      if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || c === "_") {
        let j = i;
        while (j < s.length && ((s[j] >= "a" && s[j] <= "z") || (s[j] >= "A" && s[j] <= "Z") || (s[j] >= "0" && s[j] <= "9") || s[j] === "_")) j++;
        out.push({ k: "i", v: s.slice(i, j) }); i = j; continue;
      }
      const two = s.slice(i, i + 2);
      if (two === "==" || two === "!=" || two === "<=" || two === ">=" || two === "&&" || two === "||") { out.push({ k: "o", v: two }); i += 2; continue; }
      if ("+-*/%<>!?:(),".indexOf(c) >= 0) { out.push({ k: "o", v: c }); i++; continue; }
      return null;
    }
    return out;
  }
  function evalExpr(src, vars) {
    const t = tokenize(src); if (!t || !t.length) return NaN;
    let p = 0, d = 0;
    const eat = (op) => t[p] && t[p].k === "o" && t[p].v === op ? (p++, true) : false;
    const e = () => tern();
    const tern = () => { const c = or(); if (!eat("?")) return c; if (++d > 16) return NaN; const a = e(); if (!eat(":")) return NaN; const b = e(); d--; return toBool(c) ? a : b; };
    const or = () => { let l = and(); while (eat("||")) { const r = and(); l = toBool(l) || toBool(r); } return l; };
    const and = () => { let l = eq(); while (eat("&&")) { const r = eq(); l = toBool(l) && toBool(r); } return l; };
    const eq = () => { let l = rel(); while (true) { if (eat("==")) l = l === rel(); else if (eat("!=")) l = l !== rel(); else return l; } };
    const rel = () => { let l = add(); while (true) { if (eat("<")) l = toNum(l) < toNum(add()); else if (eat("<=")) l = toNum(l) <= toNum(add()); else if (eat(">")) l = toNum(l) > toNum(add()); else if (eat(">=")) l = toNum(l) >= toNum(add()); else return l; } };
    const add = () => { let l = mul(); while (true) { if (eat("+")) l = toNum(l) + toNum(mul()); else if (eat("-")) l = toNum(l) - toNum(mul()); else return l; } };
    const mul = () => { let l = un(); while (true) { if (eat("*")) l = toNum(l) * toNum(un()); else if (eat("/")) { const x = toNum(un()); l = x === 0 ? NaN : toNum(l) / x; } else if (eat("%")) { const x = toNum(un()); l = x === 0 ? NaN : toNum(l) % x; } else return l; } };
    const un = () => { if (eat("-")) return -toNum(un()); if (eat("+")) return toNum(un()); if (eat("!")) return !toBool(un()); return prim(); };
    const prim = () => {
      const x = t[p]; if (!x) return NaN;
      if (x.k === "n" || x.k === "s") { p++; return x.v; }
      if (x.k === "i") {
        p++; if (x.v === "true") return true; if (x.v === "false") return false;
        if (eat("(")) {
          if (++d > 16 || !Object.prototype.hasOwnProperty.call(FNS, x.v)) return NaN;
          const args = []; if (!eat(")")) { do { args.push(toNum(e())); } while (eat(",")); if (!eat(")")) return NaN; }
          d--; return args.some((n) => !Number.isFinite(n)) ? NaN : FNS[x.v](args);
        }
        return Object.prototype.hasOwnProperty.call(vars, x.v) ? vars[x.v] : NaN;
      }
      if (eat("(")) { if (++d > 16) return NaN; const v = e(); if (!eat(")")) return NaN; d--; return v; }
      return NaN;
    };
    const res = e(); return p === t.length ? res : NaN;
  }
  function readVars() {
    const vars = Object.create(null);
    document.querySelectorAll("input,select,textarea").forEach((el) => {
      const key = el.name || el.id; if (!key) return;
      if (el.type === "checkbox") { vars[key] = el.checked ? 1 : 0; return; }
      if (el.type === "radio") { if (el.checked) vars[key] = el.value !== "" && Number.isFinite(Number(el.value)) ? Number(el.value) : el.value; return; }
      const raw = String(el.value ?? "").trim();
      if (el.type === "number" || el.type === "range") { vars[key] = raw === "" ? NaN : Number(raw); return; }
      vars[key] = raw !== "" && Number.isFinite(Number(raw)) ? Number(raw) : raw;
    });
    return vars;
  }
  function findControls(name) {
    return Array.from(document.querySelectorAll("input,select,textarea")).filter((el) => el.name === name || el.id === name);
  }
  function recompute() {
    const vars = readVars();
    document.querySelectorAll("[data-calc]").forEach((el) => {
      const fb = el.getAttribute("data-fallback") ?? "—";
      const val = evalExpr(el.getAttribute("data-calc") || "", vars);
      if (typeof val === "number") {
        if (!Number.isFinite(val)) { el.textContent = fb; return; }
        const decAttr = el.getAttribute("data-decimals");
        const text = decAttr !== null && decAttr !== "" ? val.toFixed(Math.min(6, Math.max(0, Math.trunc(Number(decAttr) || 0)))) : String(val);
        el.textContent = (el.getAttribute("data-prefix") || "") + text + (el.getAttribute("data-suffix") || "");
      } else if (typeof val === "string") {
        el.textContent = val || fb;
      } else {
        el.textContent = val ? "Yes" : "No";
      }
    });
    document.querySelectorAll("[data-show]").forEach((el) => {
      el.hidden = !toBool(evalExpr(el.getAttribute("data-show") || "", vars));
    });
  }
  document.addEventListener("input", recompute);
  document.addEventListener("change", recompute);
  document.addEventListener("click", (ev) => {
    const btn = ev.target && ev.target.closest ? ev.target.closest("[data-set],[data-step],[data-reset]") : null;
    if (!btn) return;
    if (btn.hasAttribute("data-reset")) {
      document.querySelectorAll("input,select,textarea").forEach((el) => {
        if (el.type === "checkbox" || el.type === "radio") el.checked = el.defaultChecked;
        else if (el.tagName === "SELECT") Array.from(el.options).forEach((o) => { o.selected = o.defaultSelected; });
        else el.value = el.defaultValue;
      });
      recompute(); return;
    }
    const setAttr = btn.getAttribute("data-set");
    if (setAttr) {
      setAttr.split(";").forEach((part) => {
        const eq = part.indexOf("="); if (eq <= 0) return;
        const name = part.slice(0, eq).trim();
        let val = part.slice(eq + 1).trim();
        if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) val = val.slice(1, -1);
        findControls(name).forEach((el) => {
          if (el.type === "checkbox") el.checked = val === "true" || val === "1";
          else if (el.type === "radio") el.checked = el.value === val;
          else el.value = val;
        });
      });
      recompute(); return;
    }
    const stepAttr = btn.getAttribute("data-step");
    if (stepAttr) {
      const idx = stepAttr.indexOf(":"); if (idx <= 0) return;
      const name = stepAttr.slice(0, idx).trim();
      const delta = Number(stepAttr.slice(idx + 1).trim());
      if (!Number.isFinite(delta)) return;
      findControls(name).forEach((el) => {
        let next = (Number.isFinite(Number(el.value)) && el.value !== "" ? Number(el.value) : 0) + delta;
        if (el.min !== "" && Number.isFinite(Number(el.min))) next = Math.max(Number(el.min), next);
        if (el.max !== "" && Number.isFinite(Number(el.max))) next = Math.min(Number(el.max), next);
        el.value = String(next);
      });
      recompute();
    }
  });
  recompute();
})();`;

/** SHA-256 base64 digest of the reviewed interactive runtime for strict hash-pinned CSP (`script-src 'sha256-...'`). */
export const REVIEWED_INTERACTIVE_RUNTIME_CSP_HASH = sha256Hasher()
  .update(REVIEWED_INTERACTIVE_RUNTIME_JS)
  .digest("base64");
