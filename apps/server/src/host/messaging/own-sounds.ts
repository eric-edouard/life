import { clock } from "../../core/clock";
import type { NotificationSound } from "../../core/notification-sound";
import { readPeople } from "../../memory/people/read-people";
import { foldStoredChatRef } from "../../memory/reads/hidden-visibility";
import { messagingNow, readChatMarks, readOnceEach } from "./chat-marks";
import type { HiddenInLifeSummary } from "./hidden-in-life";
import {
  hiddenSubjectsOf,
  isChatHidden,
  isPersonHidden,
  listedChatOf,
} from "./hidden-in-life";

type Listed<T> = Omit<T, "waitingCount"> & {
  readonly sound: NotificationSound;
};

/** Who and what has a sound of its own (chat marks), named as Settings > Sounds lists them. */
export interface OwnSounds {
  readonly chats: Listed<HiddenInLifeSummary["chats"][number]>[];
  readonly people: Listed<HiddenInLifeSummary["people"][number]>[];
  /** By network (`whatsapp`); the app names it. */
  readonly sources: Record<string, NotificationSound>;
}

const withSound = (
  marks: Partial<Record<string, { sound?: NotificationSound }>>
) =>
  Object.entries(marks).flatMap(([ref, m]) =>
    m?.sound === undefined ? [] : [[ref, m.sound] as const]
  );

/** Every sound chosen in chat marks. Whoever is hidden in Life is left out; nobody is read when no one has one. */
export async function readOwnSounds(
  now = clock(),
  messaging = messagingNow
): Promise<OwnSounds> {
  const marks = readChatMarks(now, messaging);
  const sources = Object.fromEntries(withSound(marks.sources));
  const chats = withSound(marks.chats);
  const persons = withSound(marks.people);
  if (chats.length === 0 && persons.length === 0) {
    return { chats: [], people: [], sources };
  }
  const people = await readPeople();
  const messagingOf = readOnceEach(messaging);
  const hidden = hiddenSubjectsOf(marks, people.canon, (ref) =>
    foldStoredChatRef(messagingOf, ref)
  );
  const byName = (a: { name: string }, b: { name: string }) =>
    a.name.localeCompare(b.name);
  return {
    chats: chats
      .flatMap(([ref, sound]) => {
        const { chat, person } = listedChatOf(ref, people, messagingOf, now);
        return isChatHidden(hidden, people.canon, ref, person)
          ? []
          : [{ ...chat, sound }];
      })
      .toSorted(byName),
    people: persons
      .filter(([ref]) => !isPersonHidden(hidden, people.canon, ref))
      .map(([ref, sound]) => {
        const party = people.partyOf(ref);
        return {
          name: party.name,
          partyKind: party.kind,
          picture: party.picture ?? null,
          ref,
          sound,
        };
      })
      .toSorted(byName),
    sources,
  };
}
