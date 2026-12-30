import "./only-in-tests";

export interface TestFilePayload {
  buffer: Buffer;
  mimeType: string;
  name: string;
}

export interface TestElementHandle {
  evaluate: <R, A = undefined>(
    fn: (el: Element, arg: A) => R,
    arg?: A
  ) => Promise<R>;
}

export interface LocatorStep {
  exact?: boolean;
  hasNotText?: RegExp | string;
  hasText?: RegExp | string;
  index?: number;
  kind:
    | "css"
    | "filter"
    | "label"
    | "not_filter"
    | "nth"
    | "or"
    | "role"
    | "text"
    | "visible";
  left?: LocatorStep[];
  name?: RegExp | string;
  right?: LocatorStep[];
  role?: string;
  selector?: string;
  text?: RegExp | string;
}

interface SerializedMatcher {
  flags?: string;
  kind: "regex" | "string";
  value: string;
}

export interface TestLocatorHost {
  defaultTimeoutMs: number;
  elementHandleForSteps: (steps: unknown[]) => Promise<TestElementHandle>;
  evalExpr: <T>(expression: string) => Promise<T>;
  keyboard: {
    press: (key: string) => Promise<void>;
    type: (text: string, options?: { delay?: number }) => Promise<void>;
  };
  mouse: {
    click: (x: number, y: number) => Promise<void>;
  };
  setInputFilesForSteps: (
    steps: unknown[],
    files: (string | TestFilePayload)[]
  ) => Promise<void>;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const serializeMatcher = (
  m?: RegExp | string
): SerializedMatcher | undefined =>
  m === undefined
    ? undefined
    : m instanceof RegExp
      ? { flags: m.flags, kind: "regex", value: m.source }
      : { kind: "string", value: m };

/** In-page DOM resolver supporting CSS, role, text, label, filter, visible, or, and nth locator chains. */
export const RESOLVE_STEPS_FN = `function resolveSteps(steps) {
  const matchVal = (hay, m, exact) => {
    const s = String(hay ?? "").replace(/\\s+/g, " ").trim();
    if (!m) return true;
    if (m.kind === "regex") return new RegExp(m.value, m.flags).test(s);
    return exact ? s === m.value : s.includes(m.value);
  };
  const labelOf = (el) => {
    const al = el.getAttribute?.("aria-label");
    if (al) return al;
    const alb = el.getAttribute?.("aria-labelledby");
    if (alb) {
      const txt = alb.split(/\\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ").trim();
      if (txt) return txt;
    }
    if (el.id) {
      const lbl = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
      if (lbl) return lbl.textContent ?? "";
    }
    const parentLabel = el.closest?.("label");
    if (parentLabel) return parentLabel.textContent ?? "";
    return el.getAttribute?.("title") ?? el.getAttribute?.("placeholder") ?? el.textContent ?? "";
  };
  const roleMatches = (el, role) => {
    const explicit = el.getAttribute?.("role");
    if (explicit) return explicit === role;
    const tag = el.tagName?.toLowerCase();
    const type = (el.getAttribute?.("type") ?? "").toLowerCase();
    if (role === "button") return tag === "button" || (tag === "input" && ["button", "submit", "reset"].includes(type));
    if (role === "link") return tag === "a" && el.hasAttribute("href");
    if (role === "checkbox") return tag === "input" && type === "checkbox";
    if (role === "radio") return tag === "input" && type === "radio";
    if (role === "textbox") return tag === "textarea" || (tag === "input" && !["checkbox", "radio", "button", "submit", "reset", "hidden", "file"].includes(type));
    if (role === "searchbox") return tag === "input" && type === "search";
    if (role === "combobox") return tag === "select";
    if (role === "heading") return /^h[1-6]$/.test(tag);
    if (role === "dialog") return tag === "dialog";
    if (role === "switch") return tag === "input" && type === "checkbox";
    if (role === "img") return tag === "img" || tag === "svg";
    if (role === "status") return tag === "output";
    if (role === "listitem") return tag === "li";
    if (role === "list") return tag === "ul" || tag === "ol";
    if (role === "tab") return false;
    return false;
  };
  let roots = [document];
  for (const step of steps) {
    const next = [];
    if (step.kind === "css") {
      for (const r of roots) {
        if (step.selector === ":scope") { next.push(r); continue; }
        for (const el of r.querySelectorAll(step.selector)) next.push(el);
      }
    } else if (step.kind === "role") {
      for (const r of roots) {
        for (const el of r.querySelectorAll("*")) {
          if (roleMatches(el, step.role) && isVisible(el) && !el.closest('[aria-hidden="true"]') && matchVal(labelOf(el), step.name, step.exact)) next.push(el);
        }
      }
    } else if (step.kind === "text") {
      for (const r of roots) {
        const all = [...r.querySelectorAll("*")].filter((el) => {
          const tag = el.tagName.toLowerCase();
          if (tag === "script" || tag === "style") return false;
          return matchVal(el.innerText ?? el.textContent, step.text, step.exact);
        });
        const deepest = all.filter((el) => !all.some((other) => other !== el && el.contains(other)));
        next.push(...deepest);
      }
    } else if (step.kind === "label") {
      for (const r of roots) {
        for (const el of r.querySelectorAll("input,textarea,select,button,[aria-label],[aria-labelledby]")) {
          if (matchVal(labelOf(el), step.text, step.exact)) next.push(el);
        }
      }
    } else if (step.kind === "filter") {
      for (const el of roots) {
        if (matchVal(el.innerText ?? el.textContent, step.hasText, false)) next.push(el);
      }
    } else if (step.kind === "not_filter") {
      for (const el of roots) {
        if (!matchVal(el.innerText ?? el.textContent, step.hasNotText, false)) next.push(el);
      }
    } else if (step.kind === "visible") {
      for (const el of roots) {
        if (typeof isVisible === "function" && isVisible(el)) next.push(el);
      }
    } else if (step.kind === "or") {
      next.push(...resolveSteps(step.left ?? []), ...resolveSteps(step.right ?? []));
    } else if (step.kind === "nth") {
      const target = roots[step.index];
      if (target) next.push(target);
    }
    roots = [...new Set(next)];
  }
  return roots;
}`;

export const isElementVisibleExpr = `(el) => {
  if (!el || !(el instanceof Element)) return false;
  if (typeof el.checkVisibility === "function" && !el.checkVisibility({ checkOpacity: false, checkVisibilityCSS: true })) return false;
  const closedDetails = el.parentElement?.closest("details:not([open])");
  if (closedDetails && !el.closest("summary")) return false;
  let cur = el;
  while (cur && cur instanceof Element) {
    const s = getComputedStyle(cur);
    if (s.display === "none" || s.visibility === "hidden") return false;
    cur = cur.parentElement;
  }
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}`;

export const parseCssSteps = (
  selector: string,
  options?: { hasNotText?: RegExp | string; hasText?: RegExp | string }
): LocatorStep[] => {
  let raw = selector.trim();
  let onlyVisible = false;
  if (raw.endsWith(":visible")) {
    raw = raw.slice(0, -":visible".length).trim();
    onlyVisible = true;
  }
  const hasTextMatch = /^(.*):has-text\((['"])([\s\S]*)\2\)$/u.exec(raw);
  const steps: LocatorStep[] =
    hasTextMatch !== null
      ? [
          { kind: "css", selector: (hasTextMatch[1] ?? "").trim() || "*" },
          { hasText: hasTextMatch[3] ?? "", kind: "filter" },
        ]
      : [{ kind: "css", selector: raw || "*" }];
  if (options?.hasText !== undefined) {
    steps.push({ hasText: options.hasText, kind: "filter" });
  }
  if (options?.hasNotText !== undefined) {
    steps.push({ hasNotText: options.hasNotText, kind: "not_filter" });
  }
  if (onlyVisible) {
    steps.push({ kind: "visible" });
  }
  return steps;
};

export class TestLocator {
  private readonly page: TestLocatorHost;
  private readonly steps: readonly LocatorStep[];

  constructor(page: TestLocatorHost, steps: readonly LocatorStep[]) {
    this.page = page;
    this.steps = steps;
  }

  private serializedSteps(): unknown[] {
    const ser = (steps: readonly LocatorStep[]): unknown[] =>
      steps.map((s) => ({
        ...(s.exact !== undefined ? { exact: s.exact } : {}),
        ...(s.hasNotText !== undefined
          ? { hasNotText: serializeMatcher(s.hasNotText) }
          : {}),
        ...(s.hasText !== undefined
          ? { hasText: serializeMatcher(s.hasText) }
          : {}),
        ...(s.index !== undefined ? { index: s.index } : {}),
        kind: s.kind,
        ...(s.left !== undefined ? { left: ser(s.left) } : {}),
        ...(s.name !== undefined ? { name: serializeMatcher(s.name) } : {}),
        ...(s.right !== undefined ? { right: ser(s.right) } : {}),
        ...(s.role !== undefined ? { role: s.role } : {}),
        ...(s.selector !== undefined ? { selector: s.selector } : {}),
        ...(s.text !== undefined ? { text: serializeMatcher(s.text) } : {}),
      }));
    return ser(this.steps);
  }

  or(other: TestLocator): TestLocator {
    return new TestLocator(this.page, [
      { kind: "or", left: [...this.steps], right: [...other.steps] },
    ]);
  }

  locator(
    selector: string,
    options?: { hasNotText?: RegExp | string; hasText?: RegExp | string }
  ): TestLocator {
    return new TestLocator(this.page, [
      ...this.steps,
      ...parseCssSteps(selector, options),
    ]);
  }

  getByText(text: RegExp | string, options?: { exact?: boolean }): TestLocator {
    return new TestLocator(this.page, [
      ...this.steps,
      {
        ...(options?.exact !== undefined ? { exact: options.exact } : {}),
        kind: "text",
        text,
      },
    ]);
  }

  getByRole(
    role: string,
    options?: { exact?: boolean; name?: RegExp | string }
  ): TestLocator {
    return new TestLocator(this.page, [
      ...this.steps,
      {
        ...(options?.exact !== undefined ? { exact: options.exact } : {}),
        kind: "role",
        ...(options?.name !== undefined ? { name: options.name } : {}),
        role,
      },
    ]);
  }

  getByLabel(
    text: RegExp | string,
    options?: { exact?: boolean }
  ): TestLocator {
    return new TestLocator(this.page, [
      ...this.steps,
      {
        ...(options?.exact !== undefined ? { exact: options.exact } : {}),
        kind: "label",
        text,
      },
    ]);
  }

  filter(options: {
    hasNotText?: RegExp | string;
    hasText?: RegExp | string;
  }): TestLocator {
    const next: LocatorStep[] = [...this.steps];
    if (options.hasText !== undefined) {
      next.push({ hasText: options.hasText, kind: "filter" });
    }
    if (options.hasNotText !== undefined) {
      next.push({ hasNotText: options.hasNotText, kind: "not_filter" });
    }
    return new TestLocator(this.page, next);
  }

  first(): TestLocator {
    return this.nth(0);
  }

  nth(index: number): TestLocator {
    return new TestLocator(this.page, [...this.steps, { index, kind: "nth" }]);
  }

  private async runOnElements<T>(body: string, arg?: unknown): Promise<T> {
    const expr = `(async () => {
      const isVisible = ${isElementVisibleExpr};
      const resolve = ${RESOLVE_STEPS_FN};
      const els = resolve(${JSON.stringify(this.serializedSteps())});
      const single = (list) => {
        if (list.length > 1) throw new Error("strict mode violation: resolved to " + list.length + " elements");
        return list[0];
      };
      const arg = ${JSON.stringify(arg ?? null)};
      ${body}
    })()`;
    return await this.page.evalExpr<T>(expr);
  }

  async count(): Promise<number> {
    return await this.runOnElements<number>("return els.length;");
  }

  async isVisible(): Promise<boolean> {
    return await this.runOnElements<boolean>(
      "return els.some((e) => isVisible(e));"
    );
  }

  async allInnerTexts(): Promise<string[]> {
    return await this.runOnElements<string[]>(
      "return els.map((e) => String(e.innerText ?? e.textContent ?? ''));"
    );
  }

  async allTextContents(): Promise<string[]> {
    return await this.runOnElements<string[]>(
      "return els.map((e) => String(e.textContent ?? ''));"
    );
  }

  async selectOption(
    value: string | { label?: string; value?: string }
  ): Promise<void> {
    await this.waitFor({ state: "visible" });
    await this.runOnElements<void>(
      `const e = single(els); if (!e) throw new Error("selectOption target missing");
       const want = typeof arg === "string" ? arg : (arg.value ?? arg.label ?? "");
       if (e.options) {
         const opt = [...e.options].find((o) => o.value === want || o.label === want || o.textContent?.trim() === want);
         if (!opt) throw new Error("selectOption found no option " + want);
         e.value = opt.value;
       } else {
         e.value = want;
       }
       e.dispatchEvent(new Event("input", { bubbles: true }));
       e.dispatchEvent(new Event("change", { bubbles: true }));`,
      value
    );
  }

  async isHidden(): Promise<boolean> {
    return !(await this.isVisible());
  }

  async isChecked(): Promise<boolean> {
    await this.waitFor({ state: "attached" });
    return await this.runOnElements<boolean>(
      'const e = single(els); return Boolean(e && (e.checked === true || e.getAttribute("aria-checked") === "true"));'
    );
  }

  async isDisabled(): Promise<boolean> {
    await this.waitFor({ state: "attached" });
    return await this.runOnElements<boolean>(
      'const e = single(els); return Boolean(e && (e.disabled === true || e.getAttribute("aria-disabled") === "true"));'
    );
  }

  async isEnabled(): Promise<boolean> {
    return !(await this.isDisabled());
  }

  async textContent(options?: { timeout?: number }): Promise<string | null> {
    await this.waitFor({
      state: "attached",
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    });
    return await this.runOnElements<string | null>(
      "const e = single(els); return e ? (e.textContent ?? '') : null;"
    );
  }

  async innerText(options?: { timeout?: number }): Promise<string> {
    await this.waitFor({
      state: "attached",
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    });
    return await this.runOnElements<string>(
      "const e = single(els); return e ? String(e.innerText ?? e.textContent ?? '') : '';"
    );
  }

  async innerHTML(options?: { timeout?: number }): Promise<string> {
    await this.waitFor({
      state: "attached",
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    });
    return await this.runOnElements<string>(
      "const e = single(els); return e ? String(e.innerHTML ?? '') : '';"
    );
  }

  async getAttribute(
    name: string,
    options?: { timeout?: number }
  ): Promise<string | null> {
    await this.waitFor({
      state: "attached",
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    });
    return await this.runOnElements<string | null>(
      "const e = single(els); return e ? e.getAttribute(arg) : null;",
      name
    );
  }

  async inputValue(options?: { timeout?: number }): Promise<string> {
    await this.waitFor({
      state: "attached",
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    });
    return await this.runOnElements<string>(
      "const e = single(els); return e ? String(e.value ?? '') : '';"
    );
  }

  async boundingBox(): Promise<{
    height: number;
    width: number;
    x: number;
    y: number;
  } | null> {
    return await this.runOnElements<{
      height: number;
      width: number;
      x: number;
      y: number;
    } | null>(
      "const e = single(els); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height };"
    );
  }

  async waitFor(options?: {
    state?: "attached" | "detached" | "hidden" | "visible";
    timeout?: number;
  }): Promise<void> {
    const state = options?.state ?? "visible";
    const timeout = options?.timeout ?? this.page.defaultTimeoutMs;
    const deadline = performance.now() + timeout;
    for (;;) {
      let ok = false;
      try {
        ok = await this.runOnElements<boolean>(
          `if (arg === "detached") return els.length === 0;
           const e = single(els);
           if (arg === "attached") return Boolean(e);
           if (arg === "hidden") return !e || !isVisible(e);
           return Boolean(e && isVisible(e));`,
          state
        );
      } catch (error: unknown) {
        if (
          error instanceof Error &&
          error.message.includes("strict mode violation")
        ) {
          throw error;
        }
        ok = false;
      }
      if (ok) {
        return;
      }
      if (performance.now() >= deadline) {
        throw new Error(
          `TestLocator.waitFor(${state}) timed out after ${timeout}ms for ${JSON.stringify(this.steps)}`
        );
      }
      await sleep(25);
    }
  }

  async click(options?: { force?: boolean; timeout?: number }): Promise<void> {
    const timeout = options?.timeout ?? this.page.defaultTimeoutMs;
    const deadline = performance.now() + timeout;
    const force = options?.force === true;
    for (;;) {
      let target: { why: string } | { x: number; y: number } | null;
      try {
        // A covered button is one nobody can press: wait for the cover to go, never click through it.
        target = await this.runOnElements(
          `const e = single(els);
           if (arg === true) {
             if (!e) return { why: "missing" };
             e.scrollIntoView({ block: "center", inline: "center" });
             e.click();
             return null;
           }
           if (!e || !isVisible(e)) return { why: "not visible" };
           if (e.matches(":disabled") || e.getAttribute("aria-disabled") === "true") return { why: "disabled" };
           e.scrollIntoView({ block: "center", inline: "center" });
           const from = e.getBoundingClientRect();
           await new Promise((done) => setTimeout(done, 50));
           const r = e.getBoundingClientRect();
           if (!e.isConnected || r.x !== from.x || r.y !== from.y) return { why: "moving" };
           const x = r.left + r.width / 2;
           const y = r.top + r.height / 2;
           const hit = document.elementFromPoint(x, y);
           if (!hit) return { why: "outside the window" };
           if (!e.contains(hit) && hit.closest("label")?.control !== e) {
             return { why: "covered by <" + hit.tagName.toLowerCase() + " id=" + hit.id + ">" };
           }
           return { x, y };`,
          force
        );
      } catch (error: unknown) {
        if (
          error instanceof Error &&
          error.message.includes("strict mode violation")
        ) {
          throw error;
        }
        target = { why: String(error) };
      }
      if (target === null) {
        break;
      }
      if ("x" in target) {
        await this.page.mouse.click(target.x, target.y);
        break;
      }
      if (performance.now() >= deadline) {
        throw new Error(
          `TestLocator.click() timed out after ${timeout}ms (${target.why}) for ${JSON.stringify(this.steps)}`
        );
      }
      await sleep(25);
    }
    await sleep(25);
  }

  async fill(value: string, options?: { timeout?: number }): Promise<void> {
    await this.waitFor({
      state: "visible",
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    });
    await this.runOnElements<void>(
      `const e = single(els); if (!e) throw new Error("fill target missing");
       if (e.matches(":disabled") || e.readOnly === true) throw new Error("fill target cannot be edited");
       e.focus();
       const proto = e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
       const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
       if (setter) setter.call(e, arg); else e.value = arg;
       e.dispatchEvent(new Event("input", { bubbles: true }));
       e.dispatchEvent(new Event("change", { bubbles: true }));`,
      value
    );
  }

  async focus(options?: { timeout?: number }): Promise<void> {
    await this.waitFor({
      state: "attached",
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    });
    await this.runOnElements<void>("single(els)?.focus();");
  }

  async press(key: string, options?: { timeout?: number }): Promise<void> {
    await this.focus(options);
    await this.page.keyboard.press(key);
  }

  async pressSequentially(
    text: string,
    options?: { timeout?: number }
  ): Promise<void> {
    await this.focus(options);
    for (const ch of text) {
      await this.page.keyboard.type(ch);
    }
  }

  async elementHandle(): Promise<TestElementHandle> {
    await this.waitFor({ state: "attached" });
    return await this.page.elementHandleForSteps(this.serializedSteps());
  }

  async check(options?: { timeout?: number }): Promise<void> {
    await this.waitFor({
      state: "visible",
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    });
    const checked = await this.runOnElements<boolean>(
      "return Boolean(els[0]?.checked);"
    );
    if (!checked) {
      await this.click(options);
    }
  }

  async uncheck(options?: { timeout?: number }): Promise<void> {
    await this.waitFor({
      state: "visible",
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    });
    const checked = await this.runOnElements<boolean>(
      "return Boolean(els[0]?.checked);"
    );
    if (checked) {
      await this.click(options);
    }
  }

  async setInputFiles(
    files: string | TestFilePayload | (string | TestFilePayload)[]
  ): Promise<void> {
    await this.waitFor({ state: "attached" });
    const list = Array.isArray(files) ? files : [files];
    await this.page.setInputFilesForSteps(this.serializedSteps(), list);
  }

  async evaluate<R, E extends Element = Element, A = undefined>(
    fn: (el: E, arg: A) => R,
    arg?: A
  ): Promise<R> {
    await this.waitFor({ state: "attached" });
    const expr = `(() => {
      const isVisible = ${isElementVisibleExpr};
      const resolve = ${RESOLVE_STEPS_FN};
      const els = resolve(${JSON.stringify(this.serializedSteps())});
      return (${fn.toString()})(els[0], ${JSON.stringify(arg ?? null)});
    })()`;
    return await this.page.evalExpr<R>(expr);
  }

  async evaluateAll<R, A = undefined>(
    fn: (els: Element[], arg: A) => R,
    arg?: A
  ): Promise<R> {
    const expr = `(() => {
      const isVisible = ${isElementVisibleExpr};
      const resolve = ${RESOLVE_STEPS_FN};
      const els = resolve(${JSON.stringify(this.serializedSteps())});
      return (${fn.toString()})(els, ${JSON.stringify(arg ?? null)});
    })()`;
    return await this.page.evalExpr<R>(expr);
  }
}
