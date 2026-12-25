# Two Lives, connected

Picked baseline, 25 Dec 2026 (not yet built on iOS/Android; server + CLI + Ask Life tools landed in #5740). All people and data are made up.

`index.html` stands alone: 95 scenes in 8 groups, both people's phones side by side, dark and light. Tap inside the phones, use the arrow keys, or link to a scene: `index.html?theme=light&log=A#d-quiet`.

## Owner picks (25 Dec 2026)

| Choice | Picked | Notes |
| --- | --- | --- |
| Answers Life gave by itself, in the chat (`log`) | **A** | Each direct answer gets its own quiet line in the Life chat, opening in place |
| Where the choice lives (`place`) | **A + B (both)** | Lives in Settings › Privacy › Connected Lives **and** directly on the person's own page (one source of truth, two entry points) |
| Buttons on an answer (`acts`) | **A** | Full width: `Send answer`, `Don't share`, `Later` |
| Motion & polish | **North Star baseline** | Smooth transitions/animations, zero blinking or layout shifts, full uniformity with Life's onboarding and Settings |
| All 11 drawing decisions below | **Approved as drawn** | Including structured `Ask me first` / `Answer directly` privacy gate in code + unstructured plain-English instructions on top |

## Decisions in the drawing

1. **One picture everywhere.** Two faces and a line. Your phone stands in the line: asked first. The line passes over it: answered directly. A gap: paused, asleep or cut.
2. **Names.** Connected Lives, Ask me first, Answer directly, Instructions, History, Pause, Disconnect. "Peer", "pair" and "trust" never show.
3. **Two choices, one each.** Each person sets only what their own Life answers. The other's setting is never shown.
4. **Private by courtesy.** A pause reads "isn't answering right now". Later isn't reported. "Sam didn't share this" carries no reason.
5. **"From Leo's Life" or "From Sam".** The first was automatic, the second was checked by a person.
6. **The exact words that left are one tap away**, for questions as well as answers.
7. **Unsure means ask first**, even when answering directly. Life never suggests a lie to cover a surprise.
8. **The floor.** Passwords, codes and payment details are never shared, in any mode. A refusal is a quiet line.
9. **One notification per question**, no reminders. Direct answers never notify.
10. **A Life on a new computer must connect again.**
11. **One Mac mini:** two macOS accounts and the same invite as anyone else. The page says plainly that whoever administers the Mac could reset the other's password.

## To settle before building

- **Both accounts must stay signed in** for both Lives to run, and each signs in once after a restart. Check services, ports and Never sleep with two accounts on one Mac.
- **Space and memory for a second Life** are placeholders (40 GB). Measure them.
- **"Life stopped at 21:04"** needs Life to report its own logout before it ends. If it can't, use the restart wording.
- **Moving one Life to another computer** has no button today (`docs/use/move.md`).
- **Taking back** needs a receipt: "never got it" is allowed only when that is certain.
- **An invite to someone without Life** opens a web page, which needs a home and a privacy line.
- **Rules to change with the owner's yes:** answers between Lives are a new way for things to leave the computer (`SECURITY.md`, `acts-and-sends.md`).
- **Loops:** two Lives asking each other need a limit in code. No screen is drawn for it.
- **Not drawn:** iPhone Duo (the iPhone view, wider), Android and a Windows computer shared by two people.
