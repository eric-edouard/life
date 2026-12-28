# The iPhone app

Reference: the folders of the iPhone app, and where to start.

The app has three tabs, Life, Messaging and Search, one field to ask with, and a pendant to look after. These folders draw it.
Within each feature, shared files build for both destinations. XcodeGen selects nested Phone folders for iOS
and Mac folders for Mac Catalyst. Keep the same interface on both sides. Only the phone runs pendant capture.

- `Pendant/Phone/` and `Pendant/Mac/` select device services, alarms, wake detection and firmware.
- `LiveActivity/Phone/` and `LiveActivity/Mac/` select the activity host and debug gallery.
- `Onboarding/Phone/` and `Onboarding/Mac/` select the QR scanner and local Mac pairing. `Pendant/Mac/PhoneServices.swift` supplies the Mac owner prompt.
- `Root/Phone/` preserves the tab tree. `Root/Mac/` places the same routes beside their roots. Both select modal sheet environment forwarding.
- `Settings/Phone/` keeps the phone pages. `Settings/Mac/` shows the live flow and settings index.
- `Messaging/Phone/` keeps touch actions. `Messaging/Mac/` exposes those actions on right-click.
- `Field/Phone/` keeps the phone keyboard. `Field/Mac/` submits the composer on Return.
- `DesignSystem/Phone/` and `DesignSystem/Mac/` supply local device wording and pointer behavior.

The logic without a screen is next door, in `../Kit` and `../LifeWire`.

| Folder            | What it holds                                                               |
| ----------------- | --------------------------------------------------------------------------- |
| `Root/`           | The app itself: its launch, its tabs, and what may open over them.          |
| `Connector/`      | The phone's line to Life: every read, and every tap that changes something. |
| `DesignSystem/`   | The parts every screen is made of, and the gallery that shows them.         |
| `Thread/`         | The Life tab: the conversation, its answers, "Hey Life" as it runs.         |
| `Blocks/`         | The richer pieces of an answer: a table, a place, a timeline, a question.   |
| `Items/`          | Cards and matters: what Life asks, and what it is following.                |
| `Field/`          | The field at the bottom: typing, files, a preview of what was dictated.     |
| `Dictation/`      | Speaking instead of typing, in every field.                                 |
| `Messaging/`      | The Messaging tab: the list of chats, a chat, its messages.                 |
| `People/`         | A person, as a row, a chip or a card.                                       |
| `Profile/`        | The page on one person.                                                     |
| `AgentWork/`      | What the agents are working on right now.                                   |
| `ComputerScreen/` | Seeing the owner's computer, and controlling it, from the phone.            |
| `ConnectedLives/` | Other people’s Lives connected to the owner’s: the picture, controls, history. |
| `Playback/`       | Playing a recording.                                                        |
| `Pendant/`        | Pairing the pendant, bringing its sound in, and how it is doing.            |
| `Sync/`           | Sends the sound to the owner's computer, and brings back what is new.       |
| `Connection/`     | Whether the phone reaches Life, and pairing it.                             |
| `Onboarding/`     | The first run.                                                              |
| `LiveActivity/`   | What shows on the Lock Screen and in the Dynamic Island while Life works.   |
| `Search/`         | Global search, over the page it was asked from.                             |
| `Settings/`       | Every setting.                                                              |
| `Export/`         | Backup and restore, on the phone.                                           |
| `Health/`         | Apple Health, and reporting the app's own errors.                           |
| `HeyLife/`        | Setting up “Hey Life”: the person's voice, the practice and what is ready.  |
| `Intents/`        | "Am I recording?", asked of Siri or Shortcuts.                              |
| `Siri/`           | Life's tools for Siri.                                                      |
| `Toasts/`         | The short messages at the top.                                              |
| `Sounds/`         | The three sounds of "Hey Life".                                             |
| `E2E/`            | A made-up Life for the tests that tap through the app.                      |

The other three are pictures: the app's icon and the marks of networks and links.

## Where to start

- What opens, and from where: `Root/RootView.swift`.
- What a tap does: `Connector/LifeStore+Actions.swift`.
- What Life's answer looks like: `Thread/AnswerView.swift`.
- A new screen: open Settings → Computer → Connection and setup → Developer on the phone, and build from the gallery.
- The rules for changing it: [the app's rules](../AGENTS.md).
