/// Phone-owned, reviewed declarative interactive runtime injected via `WKUserScript` in `.defaultClient` while
/// `allowsContentJavaScript` stays `false` for all page content. Pure expression evaluator over `data-calc`,
/// `data-show`, `data-set`, `data-step` and `data-reset`: zero `eval`, zero `Function`, zero network/WebRTC APIs.
public enum ArtifactInteractiveRuntime {
    public static let source = #"""
        (() => {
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
              if (c === " " || c === "\t" || c === "\n" || c === "\r") { i++; continue; }
              if (c >= "0" && c <= "9") {
                let j = i, dot = false;
                while (j < s.length && ((s[j] >= "0" && s[j] <= "9") || (s[j] === "." && !dot))) { if (s[j] === ".") dot = true; j++; }
                out.push({ k: "n", v: Number(s.slice(i, j)) }); i = j; continue;
              }
              if (c === "'") {
                let j = i + 1; while (j < s.length && s[j] !== "'") { if (s[j] === "\\") return null; j++; }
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
        })();
        """#
}
