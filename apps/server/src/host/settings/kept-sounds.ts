import { keepSound } from "../../core/notification-sounds";
import { isObject } from "../../core/settings";
import type { SettingChange } from "../../wire/settings/setting-definitions";

/**
 * `changes` with each sound of `phone.notificationSounds` as Life stores it (`keepSound`): a name becomes its id, a file is
 * checked and kept, `null` clears that kind. The gate then checks the rest, as for any setting.
 */
export const withKeptSounds = (
  changes: readonly SettingChange[],
  may: Parameters<typeof keepSound>[1]
): Promise<SettingChange[]> =>
  Promise.all(
    changes.map(async (change) => {
      if (
        change.key !== "phone.notificationSounds" ||
        !isObject(change.value)
      ) {
        return change;
      }
      const value: Record<string, unknown> = {};
      for (const [kind, sound] of Object.entries(change.value)) {
        if (sound !== null) {
          value[kind] =
            typeof sound === "string" ? await keepSound(sound, may) : sound;
        }
      }
      return { ...change, value };
    })
  );
