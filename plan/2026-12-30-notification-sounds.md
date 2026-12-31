# Notification sounds [DONE]

Created: 2026-12-30
Updated: 2026-12-31
Branch: t3/notification-sounds-heard
PRs: #6788, #6796, #6801, #6817

## Goal

The owner asked for customizable notification sounds, "properly unhobbled" (30 Dec 2026). Success on iPhone, Mac and Android:

- A person, a chat, a messaging app or a kind of notification can have its own sound, and the notification plays it. The system's default stays a choice.
- Life uses its own judgment (his words, 30 Dec 2026: "person-specific notifications, application-specific notification sounds", Life "should be able to have
  like full-on judgment on whatever it wants to do"): it may give any notification it raises the sound that fits, without being told which.
- He can say it in words ("make Nora's messages sound like a marimba"). Life's agent chooses a sound, or makes or finds one that did not exist,
  and sets it, with no app release and no fixed list deciding for it.
- With nothing chosen, every notification sounds exactly as today.

## What exists (main, bd6639789d)

- Every alert push says `sound: "default"` unless it is passive (`apps/push-relay/apns-request.ts`). Only the Hey Life cues have sounds of their own.
- The phone's extension already rewrites each alert from Life over the encrypted link (`NotificationService.swift`). Apple documents both halves:
  an extension may "add a sound file to a notification shortly before delivery", and named sounds are looked up in the app group's
  `Library/Sounds` ([UNNotificationSound](https://developer.apple.com/documentation/usernotifications/unnotificationsound)).
  Read again 30 Dec 2026: only "a predefined set of sounds" belongs in the bundle; "for all other sounds" iOS looks in the app's and the group's `Library/Sounds`,
  which the app can fill after install. So iOS is not limited to a shipped set.
  Linear PCM in a wav works. A sound over 30 s plays the default one. What a missing file does is undocumented.
- `phone.notificationWording` already reaches the extension and Android per kind and per pairing. Chat marks already hold `notify` per chat and person,
  written by `change_local_chat_state` from a tap or his words.
- Android fixes a channel's sound when the channel is created. Only the user can change it afterwards.

## Decisions

1. **A sound is a file named by its content.** `LIFE_STATE_DIR/notification-sounds/` holds `<id>.wav` (id: a hash of the bytes) and an index of names.
   Life ships five in the same form. Because an id never changes meaning, a phone keeps a file for good and no cache needs refreshing.
2. **Two existing stores, no new tool.** `sound` joins `notify` on a chat's, a person's and a network's marks; `phone.notificationSounds` maps a kind to a sound.
   Both optional and additive. On a network's marks `notify` becomes optional, each field is changed and cleared alone, and the draft level a network's
   `notify` sets stays apart from its sound. Kinds: `message`, `request`, `draftReady`, `answer`, `failure`, `reminder`, `calendar`, `exactAlert`, `voiceWaiting`.
   `draftReady` falls back to `request`, `failure` to `answer`.
3. **The agent brings any sound.** At the agent tool and `bun life chat-marks` / `settings`, `sound` takes a name, an id, `default` (the system's sound, whatever the app or kind has), `null` (no choice here), or the absolute
   path of an audio file. Life checks and copies it. How to find or make the audio is the agent's choice, with the shell it already has: no synthesizer, prompt recipe or
   catalogue rule. The connector (his apps) takes a name, an id or `default`: one resolver in code refuses a path there. (Names were first refused too; no two sounds share one, so refusing them protected nothing.) The settings and marks reads list every sound by id and name.
4. **Code guards what the phone needs, with errors an agent can act on.** Life decodes the file (a PCM wav itself; anything else through `ffmpeg` or macOS's `afconvert`, bounded in
   time and size) to mono 44.1 kHz 16-bit wav. Only a regular file under a size limit is opened, and the converter reads audio containers from that file alone: no playlist, no
   network, no other file. Audio already in his data may be used (a voice note as that person's sound, on his ask): the copy goes to his own apps only. Converted audio is
   refused with the measured fact, never its content. Refused with the measured fact: not audio, silent, 30 s or longer (never cut quietly), no converter on this computer.
   **Life's own judgment:** `sound`, optional, also joins a card (`submit_request_for_owner`) and a reminder (`ReminderChange`), so whoever raises one can fit its sound to what it is.
   The tool help says it exists and what it takes, never when to use it. A message from someone else plays by the stored choices, with no model in its path; a broad wish of his
   ("give my people sounds that suit them") is enough for Life to choose them all, through the marks tool with his words as today.
5. **Which sound:** the notification's own (a card's or reminder's), else the chat's, else the 1:1 person's, else the network's, else the kind's, else the system default. **Silence always wins:** a passive, quiet, muted, already read or
   refused notification gets no sound whatever is chosen. A sound never changes a level.
6. **Delivery.** `read_chat_notification` returns the resolved `sound` id, and a card's and a reminder's read carry their own. Other kinds read the paired copy of the setting, as wording does. The file comes from
   `GET /notification-sounds/<id>`, his app's token only, like `/files`. The apps fetch chosen sounds when they read the setting or marks; the extension fetches one it lacks,
   beside the picture, within its existing hold. On every path of the extension the words are held written first, then the sound is looked for, so running out of time
   delivers the words with the default sound. A push shown without a read (`exactAlert`, `voiceWaiting`) uses a sound already on the phone and never fetches. Missing, late or failed: the default sound. The words never wait past today's limit, and a name is set only once its file is whole on disk (written aside, then moved).
7. **Local notifications** use the same choice: chat banners on the Mac (its own `Library/Sounds`, as it has no app group) and reminders the phone rings itself, set again when the choice changes (a minute repeat too, whose unchanged revision skips it today). Hey Life's cues stay as they are.
8. **Android:** one channel per base channel and sound (`messages~<id>`), made when first needed, sound by a `FileProvider` address readable by the system. With no choice the
   base channel is used, so changes he made in Android's settings stand. A base channel he turned off or quieted still decides: its present importance is taken, and off stays off.
   The base channel is read again at each post, so one turned off later silences its sounds too. Unused sound channels go only past a small cap, oldest first: deleting one at once would lose
   what he changed on it. Alarms keep the alarm sound.
   **Stored shapes.** `chat-marks.json`, `settings.json` and cards: optional fields, no migration. `agent-service.sqlite` gets one nullable column by a store step (backup, parity test).
   An older Life refuses these files once a sound is chosen: accepted in the pilot, as for every additive field; its backup restores. Sounds are exported with the state folder.
9. **Privacy:** nothing new goes to Apple, Google or the relay; pushes still say `default`. `SECURITY.md` gets the new route.
10. **Screens:** his pick, 31 Dec 2026: one Sounds page (every kind, then messaging apps, then the people and chats with their own sound) plus a Sound row in each chat's info.
    The page also lists messaging apps, which the drawing lacks (he asked for them after it). A pick plays the sound; "New sound" opens an ask. `read_settings` gives his apps `ownSounds`.
    [Design](../docs/design/2026-12-30-notification-sounds/visual.html). Option A.

Left out until asked: trimming or volume controls, a sound per group member or per device, removing made sounds, new Hey Life cues.

**From the code review (30 Dec 2026):** a sound waits 4 s at most before ready words go out without it (a chat picture's own limit); `afconvert` runs only
without `ffmpeg`, and its output is stopped at a few MB.

## Checks

- Server: every input class of `sound` at each door (id, name, `default`, `null`, unknown, path from an agent, path from an app refused, a text file named `.wav`, a playlist naming another file, a folder, a pipe, too large, silence, 29 s, 30 s, no converter);
  card or reminder over chat over person over network over kind; the marks and settings files of today parse unchanged; the route refuses another token, a path in the id and an unknown id.
- A network's sound without `notify`, and each cleared alone, leaving the draft level as it was.
- iOS (Mac mini): the extension's choice as a pure function over (level, read state, chosen, file present); a pushed notification in a simulator plays from the group folder. Heard once on the owner's iPhone, since a simulator does not prove it.
- Mac: a chat banner with a chosen sound. Android emulator: the channel's sound uri, its importance after the base channel was turned off, and the system reading the address.
- Agent, three asks in different words: an existing sound for a person, one that must be made for an app, and an urgent card with no word about sounds. Judge that the first two were set and are audible, never how; the card may keep the default.
- No notification goes to anyone but the owner.

## Milestones

- [x] Plan reviewed (30 Dec: seven findings, folded in) · N0
- [x] Server: sounds, marks, setting, route · N1
- [x] iPhone and Mac play them (heard on iPhone, not yet on a Mac) · N2
- [x] Android plays them · N3
- [x] Screens, after his pick · N4
- [x] On production, heard on his iPhone, docs (a public release is his decision; the Mac banner is not yet heard) · N5

- [x] A sound for one answer of Life's, on his "add it" of 31 Dec 2026: no setting, no rule saying when · N6 (#6817)

Proof so far (31 Dec 2026):

- Android 16, hosted emulator, a throwaway test: the system's own player opened the chosen file and still played its 8 s tone 5 s in, twice. Not heard on a real phone.
- Agent asks over made-up data, plain words: "someone knocking on a door" set the built-in Knock for that person alone; "a little frog croaking twice" was made, kept (`afconvert`, no `ffmpeg`) and set for WhatsApp; an urgent card kept the default.
  An outside assistant tried its file three times: the refusal now sends it to `ask_life`, and it went there at once.
- iPhone: heard. A second card with Marimba, sent at his request, played on his phone: he described "a quick two tone" unprompted, and the file is two notes (523 then 784 Hz, 0.13 s apart).
- Mac: a banner with a chosen sound is not yet heard.
- One answer's sound: a real agent on made-up data, through the real tools. A plain sum got none; "something cheerful if it is prime" and "like a cuckoo clock" each got a sound made for that reply alone. Not yet heard on a real phone; a Mac shows no banner for answers.
