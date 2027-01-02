import {
  chip,
  clearUiFailure,
  h,
  reportUiFailure,
  spinner,
} from "./overview-draw.js";
import { askFirst } from "./overview-panel.js";
import {
  settingCardOf,
  settingsNavItem,
} from "./overview-settings-controls.js";
import {
  confirmFor,
  partitionSettings,
  resolveSettingsSelection,
} from "./overview-settings-model.js";

// Universal Life settings on Windows: two-column layout driven by `SettingsView` (`GET /status/settings`) and saved
// through the gateway's one settings writer (`POST /status/settings`). All text is drawn as text nodes.

/** @typedef {import("./overview-settings-model.js").SettingRow} SettingRow */
/** @typedef {import("./overview-settings-model.js").SettingsSelection} SettingsSelection */
/** @typedef {import("./overview-settings-model.js").SettingsView} SettingsView */

/** @param {{ back: () => void, call: (path: string, init?: RequestInit) => Promise<Response> }} given */
export function createSettings({ back, call }) {
  /** @type {SettingsView | undefined} */
  let view;
  let isLoading = false;
  /** @type {string | undefined} */
  let loadError;
  /** @type {string} */
  let search = "";
  /** @type {SettingsSelection} */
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

  const cardCtx = {
    busyKeys,
    drawContent,
    expandedInfo,
    failures,
    save,
  };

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
    const parts = partitionSettings(view);
    const trimmed = search.trim().toLowerCase();
    const isSearching = trimmed !== "";
    const active = resolveSettingsSelection(parts, selection);
    selection = active;

    navList.replaceChildren(
      ...parts.sections.map(({ section }) =>
        settingsNavItem(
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
            settingsNavItem(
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
            settingsNavItem(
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
          : h(
              "ul",
              { class: "settings-list" },
              ...items.map((item) => settingCardOf(item, cardCtx))
            ),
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
