import {
  chip,
  clearUiFailure,
  h,
  reportUiFailure,
  spinner,
} from "./overview-draw.js";
import { askFirst } from "./overview-panel.js";

// Universal Life settings on Windows: two-column layout driven by `SettingsView` (`GET /status/settings`) and saved
// through the gateway's one settings writer (`POST /status/settings`). All text is drawn as text nodes.

/** @typedef {{ id: string, title: string }} SettingSection */
/** @typedef {{ label: string, value: unknown }} SettingChoice */
/** @typedef {{ kind: string, min?: number, max?: number, options?: string[] }} SettingControl */
/** @typedef {{ title: string, what: string, effect: string, default: string, note?: string }} SettingInfo */
/** @typedef {{ isBefore: boolean, word: string }} SettingUnit */
/**
 * @typedef {{
 *   key: string,
 *   label: string,
 *   section: string,
 *   caption?: string,
 *   choices?: SettingChoice[],
 *   control: SettingControl,
 *   default: unknown,
 *   value: unknown,
 *   isChanged: boolean,
 *   isUnavailable?: boolean,
 *   hasLiveDefault?: boolean,
 *   needs?: string,
 *   rules?: string[],
 *   unit?: SettingUnit,
 *   info?: SettingInfo
 * }} SettingRow
 */
/** @typedef {{ sections: SettingSection[], settings: SettingRow[] }} SettingsView */

const UNLOCK_FROM_PHONE_KEY = "host.unlockFromPhone";
const NOT_SET = "Not set";

/** @param {unknown} a @param {unknown} b */
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Universal scope matching Mac's `SettingsFilter.includes(_:in:.universal)`. @param {SettingRow} s */
const isUniversal = (s) =>
  !s.key.startsWith("phone.") &&
  s.needs !== "pendant" &&
  s.key !== UNLOCK_FROM_PHONE_KEY;

/** @param {SettingRow} s */
const isDeveloper = (s) => (s.rules ?? []).includes("developer");

/** @param {unknown} value @param {SettingRow} [setting] @returns {string | null} */
function wordsOf(value, setting) {
  if (setting?.choices) {
    const match = setting.choices.find((c) => sameValue(c.value, value));
    if (match) {
      return match.label;
    }
  }
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === "boolean") {
    return value ? "On" : "Off";
  }
  if (typeof value === "number") {
    const num = Number.isInteger(value) ? String(value) : String(value);
    if (setting?.unit) {
      return setting.unit.isBefore
        ? `${setting.unit.word} ${num}`
        : `${num} ${setting.unit.word}`;
    }
    return num;
  }
  if (typeof value === "string") {
    return value === "" ? null : value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return null;
    }
    return value
      .map((item) => wordsOf(item, setting) ?? "")
      .filter(Boolean)
      .join(", ");
  }
  if (typeof value === "object") {
    const entries = Object.entries(
      /** @type {Record<string, unknown>} */ (value)
    )
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => {
        const w = wordsOf(v);
        return w !== null ? `${k} ${w}` : null;
      })
      .filter(Boolean);
    return entries.length > 0 ? entries.join(", ") : null;
  }
  return null;
}

/** @param {SettingRow} setting @returns {boolean} */
const usesMenu = (setting) =>
  Array.isArray(setting.choices) &&
  setting.choices.length > 0 &&
  (setting.control.kind === "page" ||
    setting.choices.length > 4 ||
    setting.choices.some(
      (c) => c.value !== null && typeof c.value === "object"
    ));

/** Confirmation prompt when a change is destructive or guarded by `confirm`/`disable`/`leaves`. @param {SettingRow} setting @param {unknown} next */
function confirmFor(setting, next) {
  const after = next === null ? setting.default : next;
  if (sameValue(after, setting.value)) {
    return null;
  }
  const rules = new Set(setting.rules);
  const hasValue = wordsOf(setting.value, setting) !== null;
  const isDisabled =
    after === null || after === undefined || after === false || after === "off";

  if (
    rules.has("disable") &&
    typeof setting.value === "number" &&
    after === null
  ) {
    return {
      button: "Remove cap",
      title: "Remove spending cap?",
      words: "Life will no longer pause model calls at a monthly limit.",
    };
  }
  if (
    rules.has("disable") &&
    hasValue &&
    setting.value !== false &&
    setting.value !== "off" &&
    isDisabled
  ) {
    return {
      button: "Turn off",
      title: `Turn off ${setting.label}?`,
      words: setting.info?.effect ?? setting.label,
    };
  }
  if (
    next === null &&
    hasValue &&
    ["page", "list", "multi", "text", "date"].includes(setting.control.kind)
  ) {
    return {
      button: "Reset",
      title: `Reset ${setting.label}?`,
      words: `Clears your current value and puts back the default (${wordsOf(setting.default, setting) ?? NOT_SET}).`,
    };
  }
  if (
    setting.control.kind === "list" &&
    Array.isArray(setting.value) &&
    Array.isArray(next)
  ) {
    const removed = setting.value.filter(
      (item) => !next.some((afterItem) => sameValue(afterItem, item))
    );
    if (removed.length > 0) {
      const items = removed
        .map((item) => wordsOf(item, setting))
        .filter(Boolean)
        .join(", ");
      return {
        button: "Remove",
        title: `Remove ${items || setting.label}?`,
        words: `Removes this item from ${setting.label}.`,
      };
    }
  }
  if (rules.has("confirm")) {
    return {
      button: wordsOf(after, setting) ?? NOT_SET,
      title: "Are you sure?",
      words: setting.info?.effect ?? setting.label,
    };
  }
  if (rules.has("leaves")) {
    const isLiveReset =
      next === null &&
      setting.hasLiveDefault === true &&
      setting.value !== null;
    const widens =
      isLiveReset ||
      (after !== null &&
        after !== false &&
        (Array.isArray(after)
          ? after.some(
              (item) =>
                !Array.isArray(setting.value) ||
                !setting.value.some((before) => sameValue(before, item))
            )
          : !sameValue(after, setting.value)));
    if (widens) {
      return {
        button: wordsOf(after, setting) ?? NOT_SET,
        title: "Are you sure?",
        words: setting.info?.effect ?? setting.label,
      };
    }
  }
  return null;
}

/** @param {{ back: () => void, call: (path: string, init?: RequestInit) => Promise<Response> }} given */
export function createSettings({ back, call }) {
  /** @type {SettingsView | undefined} */
  let view;
  let isLoading = false;
  /** @type {string | undefined} */
  let loadError;
  /** @type {string} */
  let search = "";
  /** @type {{ kind: "section", id: string } | { kind: "changed" } | { kind: "developer" } | null} */
  let selection = null;
  /** @type {Set<string>} */
  const busyKeys = new Set();
  /** @type {Map<string, string>} */
  const failures = new Map();
  /** @type {Set<string>} */
  const expandedInfo = new Set();
  /** Focus target waiting for a busy setting control to become enabled again. @type {{ setting?: string, focus: string } | null} */
  let pendingFocus = null;
  let turn = 0;

  const title = h("h1", { tabindex: "-1" }, "Settings");
  const searchInput = /** @type {HTMLInputElement} */ (
    h("input", {
      "aria-label": "Search settings",
      class: "settings-search-input",
      input: () => {
        search = searchInput.value;
        clearSearch.hidden = search === "";
        drawContent();
      },
      placeholder: "Search settings",
      type: "search",
    })
  );
  const clearSearch = h(
    "button",
    {
      "aria-label": "Clear search",
      class: "settings-search-clear",
      click: () => {
        search = "";
        searchInput.value = "";
        clearSearch.hidden = true;
        drawContent();
        searchInput.focus();
      },
      type: "button",
    },
    "Clear"
  );
  clearSearch.hidden = true;

  const navList = h("div", {
    "aria-label": "Settings sections",
    class: "settings-nav-list",
    role: "navigation",
  });
  const sidebar = h(
    "aside",
    { class: "settings-sidebar" },
    h("div", { class: "settings-search" }, searchInput, clearSearch),
    navList
  );
  const detail = h("div", { class: "settings-detail" });
  const layout = h("div", { class: "settings-layout" }, sidebar, detail);
  const state = h("div", { class: "settings-state", role: "status" });

  const el = h(
    "section",
    { class: "settings" },
    h(
      "header",
      {},
      h("div", {}, title, h("p", {}, "Changes apply across Life.")),
      h("div", { class: "buttons" }, chip("Back", back))
    ),
    state,
    layout
  );

  /** Visible universal settings grouped by section, plus Changed and Developer lists. @param {SettingsView} data */
  function partition(data) {
    const visible = data.settings.filter(isUniversal);
    const sectionTitles = new Map(data.sections.map((s) => [s.id, s.title]));
    /** @type {Map<string, SettingRow[]>} */
    const grouped = new Map();
    for (const s of visible) {
      if (isDeveloper(s)) {
        continue;
      }
      const list = grouped.get(s.section) ?? [];
      list.push(s);
      grouped.set(s.section, list);
    }
    const sections = data.sections
      .map((section) => ({ section, settings: grouped.get(section.id) ?? [] }))
      .filter((entry) => entry.settings.length > 0);
    const changed = visible.filter((s) => s.isChanged);
    const developer = visible.filter(isDeveloper);
    return { changed, developer, sectionTitles, sections, visible };
  }

  /**
   * @param {ReturnType<typeof partition>} parts
   * @returns {{ kind: "section", id: string } | { kind: "changed" } | { kind: "developer" } | null}
   */
  function resolveSelection(parts) {
    if (selection) {
      if (selection.kind === "section") {
        const currentId = selection.id;
        if (parts.sections.some((e) => e.section.id === currentId)) {
          return selection;
        }
      }
      if (selection.kind === "changed" && parts.changed.length > 0) {
        return selection;
      }
      if (selection.kind === "developer" && parts.developer.length > 0) {
        return selection;
      }
    }
    if (parts.sections.length > 0) {
      return { id: parts.sections[0].section.id, kind: "section" };
    }
    if (parts.changed.length > 0) {
      return { kind: "changed" };
    }
    if (parts.developer.length > 0) {
      return { kind: "developer" };
    }
    return null;
  }

  /** @param {SettingRow} setting @param {unknown} next */
  async function save(setting, next) {
    const prompt = confirmFor(setting, next);
    let isConfirmed = false;
    if (prompt !== null) {
      if (!(await askFirst(prompt))) {
        drawContent();
        return;
      }
      isConfirmed = true;
    }
    busyKeys.add(setting.key);
    failures.delete(setting.key);
    drawContent();
    try {
      const answer = await call("/status/settings", {
        body: JSON.stringify({
          changes: [{ key: setting.key, value: next }],
          confirmed: isConfirmed,
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      const payload = /** @type {{ error?: string, ok?: boolean }} */ (
        await answer.json().catch(() => ({}))
      );
      if (!answer.ok) {
        failures.set(
          setting.key,
          payload.error ?? "Life couldn’t save this setting."
        );
      } else {
        await load();
      }
    } catch {
      failures.set(setting.key, "Life couldn’t save this setting.");
    } finally {
      busyKeys.delete(setting.key);
      drawContent();
    }
  }

  /** @param {SettingRow} setting @param {boolean} isBusy */
  function controlOf(setting, isBusy) {
    if (setting.isUnavailable === true) {
      return h("span", { class: "quiet" }, "Unavailable");
    }
    if (usesMenu(setting) && setting.choices) {
      const choices = setting.choices;
      const currentIndex = choices.findIndex((c) =>
        sameValue(c.value, setting.value)
      );
      const select = /** @type {HTMLSelectElement} */ (
        h(
          "select",
          {
            "aria-label": setting.label,
            change: () => {
              const index = Number(select.value);
              if (
                index >= 0 &&
                index < choices.length &&
                !sameValue(choices[index].value, setting.value)
              ) {
                void save(setting, choices[index].value);
              }
            },
            "data-focus": "control",
            disabled: isBusy,
          },
          currentIndex === -1 &&
            h(
              "option",
              { disabled: true, selected: true, value: "" },
              "Unavailable"
            ),
          ...choices.map((c, index) =>
            h(
              "option",
              { selected: index === currentIndex, value: String(index) },
              c.label
            )
          )
        )
      );
      return select;
    }

    switch (setting.control.kind) {
      case "switch": {
        const isOn = setting.value === true;
        return h("button", {
          "aria-checked": String(isOn),
          "aria-label": setting.label,
          class: "switch",
          click: () => {
            void save(setting, !isOn);
          },
          "data-focus": "control",
          disabled: isBusy,
          role: "switch",
          type: "button",
        });
      }
      case "pills": {
        const choices = setting.choices ?? [];
        return h(
          "div",
          { "aria-label": setting.label, class: "pills", role: "group" },
          ...choices.map((c, index) => {
            const isSelected = sameValue(c.value, setting.value);
            return h(
              "button",
              {
                "aria-pressed": String(isSelected),
                click: () => {
                  if (!isSelected) {
                    void save(setting, c.value);
                  }
                },
                "data-focus": `pill-${index}`,
                disabled: isBusy,
                type: "button",
              },
              c.label
            );
          })
        );
      }
      case "stepper": {
        const min = setting.control.min ?? 0;
        const max = setting.control.max ?? 999;
        const current = typeof setting.value === "number" ? setting.value : min;
        return h(
          "div",
          { class: "stepper" },
          h(
            "button",
            {
              "aria-label": `Decrease ${setting.label}`,
              class: "chip",
              click: () => {
                if (current > min) {
                  void save(setting, current - 1);
                }
              },
              "data-focus": "dec",
              disabled: isBusy || current <= min,
              type: "button",
            },
            "-"
          ),
          h(
            "span",
            { class: "stepper-value" },
            wordsOf(current, setting) ?? String(current)
          ),
          h(
            "button",
            {
              "aria-label": `Increase ${setting.label}`,
              class: "chip",
              click: () => {
                if (current < max) {
                  void save(setting, current + 1);
                }
              },
              "data-focus": "inc",
              disabled: isBusy || current >= max,
              type: "button",
            },
            "+"
          )
        );
      }
      case "text":
      case "number":
      case "date": {
        const isNumber = setting.control.kind === "number";
        const isDate = setting.control.kind === "date";
        const input = /** @type {HTMLInputElement} */ (
          h("input", {
            "aria-label": setting.label,
            class: "setting-input",
            "data-focus": "input",
            disabled: isBusy,
            keydown: (/** @type {KeyboardEvent} */ event) => {
              if (event.key === "Enter") {
                submit();
              }
            },
            type: isDate ? "date" : isNumber ? "number" : "text",
            value:
              typeof setting.value === "string" ||
              typeof setting.value === "number"
                ? String(setting.value)
                : "",
          })
        );
        const submit = () => {
          const trimmed = input.value.trim();
          if (trimmed === "") {
            void save(setting, null);
            return;
          }
          if (isNumber) {
            const parsed = Number(trimmed);
            void save(setting, Number.isFinite(parsed) ? parsed : trimmed);
            return;
          }
          void save(setting, trimmed);
        };
        return h(
          "div",
          { class: "setting-inline" },
          input,
          h(
            "button",
            {
              class: "chip",
              click: submit,
              "data-focus": "save",
              disabled: isBusy,
              type: "button",
            },
            "Save"
          )
        );
      }
      case "multi": {
        const options = setting.control.options ?? [];
        const current = Array.isArray(setting.value) ? setting.value : [];
        return h(
          "ul",
          { class: "setting-multi" },
          ...options.map((option) => {
            const isOn = current.includes(option);
            const label = wordsOf(option, setting) ?? option;
            return h(
              "li",
              { class: "pair" },
              h("span", {}, label),
              h("button", {
                "aria-checked": String(isOn),
                "aria-label": label,
                class: "switch",
                click: () => {
                  const next = options.filter((opt) =>
                    opt === option ? !isOn : current.includes(opt)
                  );
                  void save(setting, next);
                },
                "data-focus": `multi-${option}`,
                disabled: isBusy,
                role: "switch",
                type: "button",
              })
            );
          })
        );
      }
      case "list": {
        /** @type {unknown[]} */
        const items = Array.isArray(setting.value) ? setting.value : [];
        const addInput = /** @type {HTMLInputElement} */ (
          h("input", {
            "aria-label": `Add to ${setting.label}`,
            class: "setting-input",
            "data-focus": "add-input",
            disabled: isBusy,
            keydown: (/** @type {KeyboardEvent} */ event) => {
              if (event.key === "Enter") {
                addItem();
              }
            },
            placeholder: "Add item",
            type: "text",
          })
        );
        const addItem = () => {
          const word = addInput.value.trim();
          if (!word) {
            return;
          }
          const next = items.includes(word) ? items : [...items, word];
          void save(setting, next);
        };
        return h(
          "div",
          { class: "setting-list-editor" },
          items.length === 0
            ? h("p", { class: "small" }, NOT_SET)
            : h(
                "ul",
                { class: "setting-list-items" },
                ...items.map((item, index) =>
                  h(
                    "li",
                    { class: "pair" },
                    h("span", {}, wordsOf(item, setting) ?? String(item)),
                    h(
                      "button",
                      {
                        class: "chip bad",
                        click: () => {
                          void save(
                            setting,
                            items.filter((other) => !sameValue(other, item))
                          );
                        },
                        "data-focus": `remove-${index}`,
                        disabled: isBusy,
                        type: "button",
                      },
                      "Remove"
                    )
                  )
                )
              ),
          h(
            "div",
            { class: "setting-inline" },
            addInput,
            h(
              "button",
              {
                class: "chip",
                click: addItem,
                "data-focus": "add",
                disabled: isBusy,
                type: "button",
              },
              "Add"
            )
          )
        );
      }
      default: {
        return h(
          "span",
          { class: "quiet" },
          wordsOf(setting.value, setting) ?? NOT_SET
        );
      }
    }
  }

  /** @param {SettingRow} setting */
  function settingCard(setting) {
    const isBusy = busyKeys.has(setting.key);
    const failure = failures.get(setting.key);
    const isInfoOpen = expandedInfo.has(setting.key);
    const defaultWords = wordsOf(setting.default, setting) ?? NOT_SET;
    const isStacked =
      setting.control.kind === "pills" ||
      setting.control.kind === "multi" ||
      setting.control.kind === "list" ||
      setting.control.kind === "text" ||
      setting.control.kind === "number" ||
      setting.control.kind === "date";

    const infoToggle =
      setting.info &&
      h(
        "button",
        {
          "aria-expanded": String(isInfoOpen),
          "aria-label": `Info about ${setting.label}`,
          class: "setting-info-toggle",
          click: () => {
            if (expandedInfo.has(setting.key)) {
              expandedInfo.delete(setting.key);
            } else {
              expandedInfo.add(setting.key);
            }
            drawContent();
          },
          "data-focus": "info",
          type: "button",
        },
        "i"
      );

    const heading = h(
      "div",
      { class: "setting-heading" },
      h(
        "div",
        { class: "setting-title-row" },
        h("span", { class: "strong" }, setting.label),
        infoToggle
      ),
      setting.caption !== undefined &&
        setting.caption !== "" &&
        h("p", { class: "small" }, setting.caption),
      h(
        "div",
        { class: "setting-meta" },
        h("span", { class: "small" }, `Default: ${defaultWords}`),
        setting.isChanged &&
          setting.isUnavailable !== true &&
          h(
            "button",
            {
              class: "setting-reset",
              click: () => {
                void save(setting, null);
              },
              "data-focus": "reset",
              disabled: isBusy,
              type: "button",
            },
            "Reset"
          )
      )
    );

    const infoBox =
      isInfoOpen &&
      setting.info &&
      h(
        "div",
        { class: "setting-info" },
        h("p", {}, setting.info.what),
        h("p", { class: "small" }, setting.info.effect),
        setting.info.note !== undefined &&
          setting.info.note !== "" &&
          h("p", { class: "small" }, setting.info.note)
      );

    const control = controlOf(setting, isBusy);

    return h(
      "li",
      {
        class: isBusy ? "setting-card busy" : "setting-card",
        "data-setting": setting.key,
      },
      isStacked
        ? h("div", { class: "setting-stack" }, heading, control)
        : h("div", { class: "pair setting-row" }, heading, control),
      infoBox,
      failure !== undefined &&
        h("p", { class: "small bad", role: "alert" }, failure)
    );
  }

  /** @param {string} label @param {boolean} isSelected @param {() => void} onClick @param {number} [badge] */
  function navItem(label, isSelected, onClick, badge) {
    return h(
      "button",
      {
        "aria-current": isSelected ? "page" : undefined,
        class: isSelected ? "settings-nav-item active" : "settings-nav-item",
        click: onClick,
        type: "button",
      },
      h("span", {}, label),
      badge !== undefined &&
        h("span", { class: "settings-badge" }, String(badge))
    );
  }

  function drawContent() {
    if (!view) {
      layout.hidden = true;
      state.hidden = false;
      state.replaceChildren(
        ...(isLoading
          ? [spinner()]
          : loadError !== undefined
            ? [
                h("p", { class: "quiet" }, loadError),
                chip("Try again", () => {
                  reportUiFailure("settings", "retry");
                  void load();
                }),
              ]
            : [spinner()])
      );
      return;
    }

    layout.hidden = false;
    state.hidden = true;
    const parts = partition(view);
    const trimmed = search.trim().toLowerCase();
    const isSearching = trimmed !== "";
    const active = resolveSelection(parts);
    selection = active;

    navList.replaceChildren(
      ...parts.sections.map(({ section }) =>
        navItem(
          section.title,
          !isSearching &&
            active?.kind === "section" &&
            active.id === section.id,
          () => {
            search = "";
            searchInput.value = "";
            clearSearch.hidden = true;
            selection = { id: section.id, kind: "section" };
            drawContent();
          }
        )
      ),
      ...(parts.changed.length > 0
        ? [
            navItem(
              "Changed by you",
              !isSearching && active?.kind === "changed",
              () => {
                search = "";
                searchInput.value = "";
                clearSearch.hidden = true;
                selection = { kind: "changed" };
                drawContent();
              },
              parts.changed.length
            ),
          ]
        : []),
      ...(parts.developer.length > 0
        ? [
            navItem(
              "Developer",
              !isSearching && active?.kind === "developer",
              () => {
                search = "";
                searchInput.value = "";
                clearSearch.hidden = true;
                selection = { kind: "developer" };
                drawContent();
              }
            ),
          ]
        : [])
    );

    /** @type {string | undefined} */
    let heading;
    /** @type {SettingRow[]} */
    let items = [];
    let emptyMessage = "No settings available.";

    if (isSearching) {
      items = parts.visible.filter((s) => {
        const sectionTitle = parts.sectionTitles.get(s.section) ?? "";
        return [
          s.label,
          s.caption ?? "",
          s.info?.what ?? "",
          s.key,
          sectionTitle,
        ].some((field) => field.toLowerCase().includes(trimmed));
      });
      emptyMessage = "No matching settings.";
    } else if (active?.kind === "section") {
      const entry = parts.sections.find((e) => e.section.id === active.id);
      heading = entry?.section.title;
      items = entry?.settings ?? [];
      emptyMessage = "No settings here.";
    } else if (active?.kind === "changed") {
      heading = "Changed by you";
      items = parts.changed;
      emptyMessage = "No changed settings.";
    } else if (active?.kind === "developer") {
      heading = "Developer";
      items = parts.developer;
      emptyMessage = "No developer settings.";
    }

    const activeEl = document.activeElement;
    /** @type {{ setting?: string, focus: string } | null} */
    let focusTarget = null;
    if (activeEl instanceof HTMLElement && detail.contains(activeEl)) {
      const focus = activeEl.dataset.focus;
      if (focus !== undefined) {
        const card = activeEl.closest("[data-setting]");
        focusTarget = {
          focus,
          setting:
            card instanceof HTMLElement ? card.dataset.setting : undefined,
        };
      }
      pendingFocus = null;
    } else if (
      pendingFocus !== null &&
      (activeEl === null || activeEl === document.body)
    ) {
      focusTarget = pendingFocus;
    } else {
      pendingFocus = null;
    }
    const detailScroll = detail.scrollTop;
    const windowScrollY = window.scrollY;

    detail.replaceChildren(
      ...[
        loadError !== undefined &&
          h(
            "div",
            { class: "row" },
            h("span", { class: "quiet" }, loadError),
            h(
              "button",
              {
                class: "chip",
                click: () => {
                  reportUiFailure("settings", "retry");
                  void load();
                },
                "data-focus": "retry",
                type: "button",
              },
              "Try again"
            )
          ),
        heading !== undefined &&
          h("h2", { class: "settings-heading" }, heading),
        items.length === 0
          ? h("p", { class: "quiet" }, emptyMessage)
          : h("ul", { class: "settings-list" }, ...items.map(settingCard)),
      ].filter(Boolean)
    );

    detail.scrollTop = detailScroll;
    if (window.scrollY !== windowScrollY) {
      window.scrollTo(window.scrollX, windowScrollY);
    }
    if (focusTarget !== null) {
      const scope =
        focusTarget.setting !== undefined
          ? detail.querySelector(
              `[data-setting="${CSS.escape(focusTarget.setting)}"]`
            )
          : detail;
      const next = scope?.querySelector(
        `[data-focus="${CSS.escape(focusTarget.focus)}"]`
      );
      if (next instanceof HTMLElement) {
        if (next.hasAttribute("disabled")) {
          pendingFocus = focusTarget;
        } else {
          pendingFocus = null;
          next.focus({ preventScroll: true });
        }
      } else {
        pendingFocus = null;
      }
    }
  }

  async function load() {
    turn += 1;
    const mine = turn;
    isLoading = true;
    loadError = undefined;
    drawContent();
    try {
      const answer = await call("/status/settings");
      if (!answer.ok) {
        throw new Error(String(answer.status));
      }
      const fresh = /** @type {SettingsView} */ (await answer.json());
      if (mine !== turn) {
        return;
      }
      view = fresh;
      clearUiFailure("settings");
    } catch {
      if (mine !== turn) {
        return;
      }
      reportUiFailure("settings", "shown");
      loadError = "Life couldn’t load settings. Try again.";
    } finally {
      if (mine === turn) {
        isLoading = false;
        drawContent();
      }
    }
  }

  return {
    /** Clears an active settings search; returns true if there was text to clear. */
    clearSearchIfActive() {
      if (search === "") {
        return false;
      }
      search = "";
      searchInput.value = "";
      clearSearch.hidden = true;
      drawContent();
      searchInput.focus({ preventScroll: true });
      return true;
    },
    el,
    show() {
      void load();
      title.focus({ preventScroll: true });
    },
  };
}

export default null;
