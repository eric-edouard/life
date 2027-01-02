// Pure formatting, filtering, partitioning, and confirmation rules for universal Life settings (`overview-settings.js`).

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
/** @typedef {{ kind: "section", id: string } | { kind: "changed" } | { kind: "developer" } | null} SettingsSelection */

const UNLOCK_FROM_PHONE_KEY = "host.unlockFromPhone";
export const NOT_SET = "Not set";

/** @param {unknown} a @param {unknown} b */
export const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Universal scope matching Mac's `SettingsFilter.includes(_:in:.universal)`. @param {SettingRow} s */
export const isUniversal = (s) =>
  !s.key.startsWith("phone.") &&
  s.needs !== "pendant" &&
  s.key !== UNLOCK_FROM_PHONE_KEY;

/** @param {SettingRow} s */
export const isDeveloper = (s) => (s.rules ?? []).includes("developer");

/** @param {unknown} value @param {SettingRow} [setting] @returns {string | null} */
export function wordsOf(value, setting) {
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
export const usesMenu = (setting) =>
  Array.isArray(setting.choices) &&
  setting.choices.length > 0 &&
  (setting.control.kind === "page" ||
    setting.choices.length > 4 ||
    setting.choices.some(
      (c) => c.value !== null && typeof c.value === "object"
    ));

/** Confirmation prompt when a change is destructive or guarded by `confirm`/`disable`/`leaves`. @param {SettingRow} setting @param {unknown} next */
export function confirmFor(setting, next) {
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

/** Visible universal settings grouped by section, plus Changed and Developer lists. @param {SettingsView} data */
export function partitionSettings(data) {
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
 * @param {ReturnType<typeof partitionSettings>} parts
 * @param {SettingsSelection} selection
 * @returns {SettingsSelection}
 */
export function resolveSettingsSelection(parts, selection) {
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

export default null;
