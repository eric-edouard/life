# Notification sounds [REVIEWING]

Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/customizable-notification-sounds
PRs: none yet

## Goal

The owner asked for customizable notification sounds, "properly unhobbled" (30 Dec 2026). Success on iPhone, Mac and Android:

- A person, a chat or a kind of notification can have its own sound, and the notification plays it.
- He can say it in words ("make Nora's messages sound like a marimba"). Life's agent chooses a sound, or makes or finds one that did not exist,
  and sets it, with no app release and no fixed list deciding for it.
- With nothing chosen, every notification sounds exactly as today.

## What exists (main, bd6639789d)

- Every alert push says `sound: "default"` unless it is passive (`apps/push-relay/apns-request.ts`). Only the Hey Life cues have sounds of their own.
- The phone's extension already rewrites each alert from Life over the encrypted link (`NotificationService.swift`). Apple documents both halves:
  an extension may "add a sound file to a notification shortly before delivery", and named sounds are looked up in the app group's
  `Library/Sounds` ([UNNotificationSound](https://developer.apple.com/documentation/usernotifications/unnotificationsound)).
  Linear PCM in a wav works. A sound over 30 s plays the default one. What a missing file does is undocumented.
- `phone.notificationWording` already reaches the extension and Android per kind and per pairing. Chat marks already hold `notify` per chat and person,
  written by `change_local_chat_state` from a tap or his words.
- Android fixes a channel's sound when the channel is created. Only the user can change it afterwards.

## Decisions

1. **A sound is a file named by its content.** `LIFE_STATE_DIR/notification-sounds/` holds `<id>.wav` (id: a hash of the bytes) and an index of names.
   Life ships five in the same form. Because an id never changes meaning, a phone keeps a file for good and no cache needs refreshing.
2. **Two existing stores, no new tool.** `sound` joins `notify` on `ChatMarks` and `PersonMarks`; `phone.notificationSounds` maps a kind to a sound.
   Both optional and additive. Kinds: `message`, `request`, `draftReady`, `answer`, `failure`, `reminder`, `calendar`, `exactAlert`, `voiceWaiting`.
   `draftReady` falls back to `request`, `failure` to `answer`.
3. **The agent brings any sound.** At the agent tool and `bun life chat-marks` / `settings`, `sound` takes a name, an id, `null` (back to the default), or the absolute
   path of an audio file. Life checks and copies it. How to find or make the audio is the agent's choice, with the shell it already has: no synthesizer, prompt recipe or
   catalogue rule. The connector (his apps) takes ids only, never a path. The settings and marks reads list every sound by id and name.
4. **Code guards what the phone needs, with errors an agent can act on.** Life decodes the file (a PCM wav itself; anything else through `ffmpeg` or macOS's `afconvert`, bounded in
   time and size) to mono 44.1 kHz 16-bit wav. Refused with the measured fact: not audio, silent, 30 s or longer (never cut quietly), no converter on this computer.
5. **Which sound:** the chat's, else the 1:1 person's, else the kind's, else the system default. **Silence always wins:** a passive, quiet, muted, already read or
   refused notification gets no sound whatever is chosen. A sound never changes a level.
6. **Delivery.** `read_chat_notification` returns the resolved `sound` id. Other kinds read the paired copy of the setting, as wording does. The file comes from
   `GET /notification-sounds/<id>`, his app's token only, like `/files`. The apps fetch chosen sounds when they read the setting or marks; the extension fetches one it lacks,
   beside the picture, within its existing hold. Missing, late or failed: the default sound. The words never wait past today's limit, and a name is set only once its file is whole on disk (written aside, then moved).
7. **Local notifications** use the same choice: chat banners on the Mac (its own `Library/Sounds`, as it has no app group) and reminders the phone rings itself, set again when the choice changes. Hey Life's cues stay as they are.
8. **Android:** one channel per base channel and sound (`messages~<id>`), made when first needed, sound by a `FileProvider` address readable by the system. With no choice the
   base channel is used, so changes he made in Android's settings stand. A base channel he turned off or quieted still decides: its present importance is taken, and off stays off.
   Channels of sounds no longer chosen are deleted. Alarms keep the alarm sound.
9. **Privacy:** nothing new goes to Apple, Google or the relay; pushes still say `default`. `SECURITY.md` gets the new route.
10. **Screens** wait for his pick (card asked 30 Dec): a Sounds page plus a row in each chat, that row alone, or words only.
    [Design](../docs/design/2026-12-30-notification-sounds/visual.html). Decisions 1 to 9 hold under all three.

Left out until asked: trimming or volume controls, a sound per group member, per network, per device, removing made sounds, new Hey Life cues.

## Checks

- Server: every input class of `sound` at each door (id, name, unknown, path from an agent, path from an app refused, a text file named `.wav`, silence, 29 s, 30 s, no converter);
  chat over person over kind; the marks and settings files of today parse unchanged; the route refuses another token, a path in the id and an unknown id.
- iOS (Mac mini): the extension's choice as a pure function over (level, read state, chosen, file present); a pushed notification in a simulator plays from the group folder. Heard once on the owner's iPhone, since a simulator does not prove it.
- Mac: a chat banner with a chosen sound. Android emulator: the channel's sound uri, its importance after the base channel was turned off, and the system reading the address.
- Agent, two different wordings: one existing sound for a person, one that must be made. Judge that it was set and is audible, never how it was made.
- No notification goes to anyone but the owner.

## Milestones

- [ ] Plan reviewed · N0
- [ ] Server: sounds, marks, setting, route · N1
- [ ] iPhone and Mac play them · N2
- [ ] Android plays them · N3
- [ ] Screens, after his pick · N4
- [ ] Released, heard on his iPhone, docs · N5
