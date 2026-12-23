# sources/

Reference: how Life reads each app and service, and how to add one.

Reading changes nothing in the app itself. Every reader gives back the same kind of thing, a `SourceEvent`
(`../records/source.ts`), with an id that stays the same, so reading twice never makes a copy. The ones that can also send
do it only for a card the owner approved.

What every source stands on:

| Folder | What it does |
| --- | --- |
| `shared/` | The contract every source fills in, and the small parsers they share. Start here. |
| `formats/` | Unpacks Apple's file formats. |
| `archive/` | Life's own copies of messages and notes, kept even after the app loses them. |
| `contacts/` | The names in the owner's address books. |
| `calendar/` | The owner's Google Calendar. |
| `matrix/` | The local message server the bridges run on. |
| `instagram/` | Instagram's own export, read for `bridges/`. |
| `tests/` | Tests that cross families. |

The families, each with one door, the file that holds its descriptor:

| Folder | What it reads | Its door |
| --- | --- | --- |
| `voice/` | Recorded conversations. The words stay with the voice server. | `voice/voice-source.ts` |
| `imessage/` | iMessage and SMS. | `imessage/imessage-source.ts` |
| `whatsapp/` | WhatsApp, on Mac and on Windows. | `whatsapp/whatsapp-source.ts` |
| `phone/` | Phone and FaceTime calls. | `phone/phone.ts` |
| `bridges/` | LINE, Instagram, Messenger, LinkedIn and Telegram. | `bridges/bridged-sources.ts` |
| `mail/` | Apple Mail and Gmail. | `mail/mail-sources.ts` |
| `notes/` | Apple Notes, with older versions. | `notes/notes.ts` |
| `assistants/` | Past chats with Claude and ChatGPT, from an export. | `assistants/assistants.ts` |
| `screen/` | Screen Time. | `screen/screen.ts` |
| `health/` | Apple Health, sent by the phone. | `health/apple-health.ts` |
| `photos/` | Apple Photos. | `photos/photos.ts` |
| `github/` | GitHub and Git, no longer read. What was kept stays readable. | `github/github.ts` |

## The one door

A **descriptor** says everything Life needs to know about a source: its name, what kind it is, how to read it, whether it
can send. The list of them is `../memory/units/source-registry.ts`, and it alone opens a family's door. The rest of Life
asks the list what a source can do, and never which app it is.

A few files are open to everyone, because they are not a source: the address book, for one. Each is named, with its
reason, in `PUBLIC_SERVICE_REASONS` in `scripts/gates/surfaces.test.ts`.

## Adding a source

The smallest one to copy is `phone/`: `phone/phone-copy.ts` copies, `phone/phone.ts` reads and holds the descriptor.

1. **Name it** in `SOURCE_NAMES` (`../core/source-name.ts`).
2. **Read it** in a new folder here: a function that takes a start and an end and gives back `SourceEvent`s. Open the
   app's own store read-only.
3. **Describe it**: export a `Descriptor` (`shared/contract.ts`) from the same folder. Only `name`, `label`, `kind`,
   `silentAfter` and `onMap` (its place on the computer overview, or `false`) are required. Leave out what it can't do; add `send` only if a card's draft can go there.
4. **List it** in `../memory/units/source-registry.ts`. The place matters: when two sources hold the same thing, the one
   listed first keeps it.
5. **Name its door** in `SOURCE_DOORS` (`scripts/gates/surfaces.test.ts`).
6. **Let the owner turn it on**: run `bun scripts/gen/source-lists.ts`. It writes the source into Settings' lists.
7. **Say what it reads**: a row in `docs/sources.md`, and in `SECURITY.md` if anything goes to a new service.

Does the app lose things Life should keep? Then Life needs its own copy. That is a new table in the archive, so ask the
owner first. The rules are in `.claude/rules/sources.md`: `archive/archive-store.ts` alone writes it, a pass copies one
slice, and `scripts/gates/copier-tests.test.ts` wants a test for an interrupted copy and one for a repeated copy.

Life refuses to start while steps 1 and 4 disagree. The tests catch steps 5 and 6.

### Adding a chat network on a bridge

It has no folder and no descriptor of its own.

1. **Name it** in `SOURCE_NAMES` (`../core/source-name.ts`).
2. **Describe it**: one entry in `NETWORKS` (`shared/networks.ts`). A missing required field does not compile.
3. **Write the lists**: `bun scripts/gen/source-lists.ts` fills Settings and the names on the iPhone, the Mac and Android.
4. **Add its mark**: `assets/marks/networks/` and `apps/ios/Life/Marks.xcassets/`.
5. **Add it to the lists that must be written by hand**: the Windows window's marks (`overview-draw.js` and
   `../host/windows/overview/overview-page.ts`), the release's bridges (`release.yml`) and the links the iPhone may open (`project.yml`,
   and `Info.plist`, which XcodeGen writes from it). `scripts/gates/network-lists.test.ts` names each one it is missing from.
6. **Update what two tests expect**: the send guard's patterns (`../agent-service/runtimes/send-guard.test.ts`) and the order of the chats
   (`../memory/units/sources.test.ts`).
7. **Say what it reads** in `docs/sources.md`, `docs/use/bridges.md` and `SECURITY.md`.

Optional, each with a fallback: its sign-in words (`../wire/settings/messaging-words.ts`), and on the phone its colour, receipt sign and
reconnect words.

Life refuses to start while steps 1 and 2 disagree. The rest of Life doesn't compare anything with a network's name:
`scripts/gates/source-names.test.ts` refuses it, but for the few places it lists with a reason.

## Where to start

- What a source can say about itself: `shared/contract.ts`.
- How a chat is read and sent to: `shared/chat-contract.ts`.
- How messages are kept: `archive/archive-store.ts`.
