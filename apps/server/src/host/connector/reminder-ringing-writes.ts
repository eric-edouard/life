import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import {
  phoneRingsOf,
  readReminderPhones,
  readReminderRung,
  reminderPhonesPath,
  reminderRungPath,
} from "../../agent-service-reads/reminder-ringing";
import { clock, DAY } from "../../core/clock";
import { writeJson } from "../../core/files";
import { notDone } from "../../core/refused";
import { deletionsNow } from "../../memory/corrections/corrections";
import { isReminderRef } from "../../memory/refs/refs";
import type { PhoneRinging } from "../../wire/main-session-wire";

/** How long a ring that has sounded is still counted as held, for a computer that was off then. */
const KEPT_FOR = 7 * DAY;
/** Rings whose holders are kept for their push's retries. */
const RUNG_KEPT = 100;

/** Keeps who held the ring Life put on the thread as `entry`, so its push, retried or after a restart, skips them. */
export function recordRung(entry: number, holders: { token?: string }[]) {
  const kept = Object.entries(readReminderRung()).filter(
    ([e]) => e !== String(entry)
  );
  const tokens = holders.flatMap((p) => p.token ?? []);
  const mine: [string, string[]][] =
    tokens.length === 0 ? [] : [[String(entry), tokens]];
  writeJson(
    reminderRungPath(),
    Object.fromEntries([...kept, ...mine].slice(-RUNG_KEPT))
  );
}

/** A phone asked: keeps what it says it holds and whether it may show it. */
export function recordRinging(
  client: string,
  { held, isAlarmRefused, isAllowed, pushToken }: PhoneRinging,
  now = clock()
) {
  // The same iPhone paired again: its old pairing holds nothing any more.
  const phones = Object.fromEntries(
    Object.entries(readReminderPhones()).filter(
      ([other, p]) =>
        other === client || pushToken === undefined || p.token !== pushToken
    )
  );
  const old = phones[client]?.held ?? [];
  // A repeat said again holds from when it was first said, not from its next time.
  const said = held?.map((h) => {
    const before =
      h.repeat === true
        ? old.find(
            (o) =>
              o.repeat === true && o.id === h.id && o.revision === h.revision
          )
        : undefined;
    return before === undefined ? h : { ...h, at: before.at };
  });
  // A ring that has sounded waits no more on the phone, yet its push is still not owed.
  const sounded = old.filter((h) => {
    const since = now.getTime() - Date.parse(h.at);
    return h.repeat !== true && since >= 0 && since < KEPT_FOR;
  });
  const refused = isAlarmRefused ?? phones[client]?.isAlarmRefused;
  phones[client] = {
    held: said === undefined ? old : [...said, ...sounded],
    ...(refused === undefined ? {} : { isAlarmRefused: refused }),
    isAllowed,
    seenAt: now.toISOString(),
    ...(pushToken === undefined ? {} : { token: pushToken }),
  };
  writeJson(reminderPhonesPath(), phones);
}

/** His revoke of an app: a lost phone holds no ring, and no longer counts as ringing. Returns its last push token if known. */
export function forgetRingingPhone(client: string): string | undefined {
  const { [client]: gone, ...phones } = readReminderPhones();
  if (gone) {
    writeJson(reminderPhonesPath(), phones);
  }
  return gone?.token;
}

/** What `ask_life` answers a phone's `ringing`: what it then sets, in place of all it had. */
export function ringingAnswerOf(client: string, ringing: PhoneRinging) {
  recordRinging(client, ringing);
  // What he deleted: its words leave the phone, delivered notifications too.
  const gone = [...deletionsNow().refs].filter(isReminderRef);

  const read = readAgentServiceStore((db) => phoneRingsOf(db), []);
  // Never an empty plan for a store that can't be read: the phone would clear what it holds.
  if (read.state !== "ok") {
    throw notDone("Life can't read your reminders right now.");
  }
  // With notifications off, alarms still ring.
  return {
    gone,
    plan: ringing.isAllowed ? read.value : read.value.filter((r) => r.alarm),
  };
}
