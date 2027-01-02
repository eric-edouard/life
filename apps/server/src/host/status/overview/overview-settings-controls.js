// DOM control, card, and nav item builders for universal Life settings (`overview-settings.js`).

import { h } from "./overview-draw.js";
import {
  NOT_SET,
  sameValue,
  usesMenu,
  wordsOf,
} from "./overview-settings-model.js";

/** @typedef {import("./overview-settings-model.js").SettingRow} SettingRow */

/** @param {SettingRow} setting @param {boolean} isBusy @param {(setting: SettingRow, next: unknown) => Promise<void>} save */
export function settingControlOf(setting, isBusy, save) {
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

/**
 * @param {SettingRow} setting
 * @param {{
 *   busyKeys: Set<string>,
 *   drawContent: () => void,
 *   expandedInfo: Set<string>,
 *   failures: Map<string, string>,
 *   save: (setting: SettingRow, next: unknown) => Promise<void>
 * }} ctx
 */
export function settingCardOf(setting, ctx) {
  const { busyKeys, drawContent, expandedInfo, failures, save } = ctx;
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

  const control = settingControlOf(setting, isBusy, save);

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
export function settingsNavItem(label, isSelected, onClick, badge) {
  return h(
    "button",
    {
      "aria-current": isSelected ? "page" : undefined,
      class: isSelected ? "settings-nav-item active" : "settings-nav-item",
      click: onClick,
      type: "button",
    },
    h("span", {}, label),
    badge !== undefined && h("span", { class: "settings-badge" }, String(badge))
  );
}

export default null;
