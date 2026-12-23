# Finishing Android parity: how to work [READY]

Reference for the agents that build, review and coordinate what is left. The goal and decisions are in
[the parity plan](../2026-12-23-android-parity.md), the features in the three inventories beside this page, and the work
itself in [the work orders](work-orders.md). This page holds the judgement: how to do an order well, what goes wrong, and when to stop.

**Done means:** every inventory row is on main and shown working, or marked not possible on Android with the reason, and
an independent check against main agrees. A merged PR is not a finished row until someone has seen the feature work.

## The five rules that matter most

1. **Port the iPhone's rules, design for Android.** The Swift code and its tests are the specification of what must
   happen. Layout, gestures, menus, back and permissions are Android's own. Never invent a rule you didn't find in Swift, and never
   drop one because it looks odd: most odd lines are a bug that happened to the owner.
2. **In doubt, do nothing outward.** No send, no delete, no freed audio, no "done". Say what is unknown.
3. **Read today's code, not the row or the order.** An order names the rules most easily missed, never all of them, and it can be wrong. The iPhone and the server change daily. Read `origin/main` the hour you start, and
   again before you hand over.
4. **Small and landed beats large and nearly ready.** One order, one PR, landed the same day. A stack is at most two PRs.
5. **Say what you did not prove.** "Compiles and unit tests pass" is not "works on a phone".

The coordinator picks orders, lands and updates the shared pages. Builders do one order at a time and merge nothing. Each review is a
fresh session. How that runs is in [Coordinating and reviewing](coordinate.md).

## The builder's steps

1. **Fetch.** Own worktree, branch `t3/android-<piece>` from newest `origin/main`.
2. **Read, in this order:** your work order; its inventory rows; the spec it names; the Swift files; **every caller of those types**, because rules hide
   in a view's `onChange` and `onDisappear`; their tests; the Android package you will extend; the server handler of every tool you call. Then
   `git log ea31a17629..origin/main -- <those Swift files>`.
   Compare the Swift and Kotlin wire models field by field: a rule often needs a field Android doesn't decode yet.
3. **Write the rule list before any code**, in the PR body. For a *strict* order, ten to thirty lines: each rule, its Swift line, the Kotlin
   place it will live, the test that proves it. For any other, the rules you found and their tests are enough. If you can't fill the Swift column, you haven't found the rule. If the list
   passes thirty, stop there and propose where to cut the order. For a *strict* order, send the list to the coordinator before you write code.
4. **Logic first, no screen.** Port the state machine as plain Kotlin with no Android import where possible. Port its Swift
   tests case by case, same names, same fixtures. A case you skip is named in the PR with its reason.
5. **Then the screen**, thin: it draws state and passes taps. Read the `life-ui-ux-design` skill first.
6. **Then the wiring:** the smallest lines in `App`, `Store`, the manifest. Search for every caller of what you changed.
7. **Prove it.** The proof table below says what your kind of order needs.
8. **Read your own diff as an enemy**, with the traps below as the checklist. Then rebase, read again what main changed near you, and push.
9. **Report** in the form at the end of this page.

## Decide it yourself, or ask

| Situation | Do |
| --- | --- |
| iPhone layout doesn't fit Android | Use the Material pattern, keep every state, action and word's meaning |
| Swift and the row disagree | Swift on main wins. Fix the row in your PR |
| Swift and `docs/` disagree | Follow Swift, name the difference in the PR |
| Two ways to build it | The one with fewer new types that still passes the ported tests |
| A small bug in code you touch | Fix it in the PR with a test |
| A bug elsewhere, the iPhone included | File an issue, link it, carry on |
| The server refuses or lacks something | Read the handler first. If the contract must change, stop and ask the coordinator |
| A test on main contradicts your change | Find which is right in Swift. Never edit the expectation only to go green |
| A gate fails | Run it on bare main. Same failure there: say so. Only yours: fix the cause |
| The order is bigger than it said | Deliver the first useful part, report the rest |
| Two honest attempts failed | Stop. Report the failing case, what you tried and what you believe. The coordinator takes over the hard part |

**Always stop and ask the coordinator** for: a new permission, host, library, third party or line in `SECURITY.md`; a stored
shape that already has data; a server contract, pairing or sign-in change; a new way to send; anything in `approved-drift.json`, a ratchet or a prompt's
inputs; removing a test; deleting data. The coordinator asks the owner only for a want, spending, a third party or a device.

## Traps, each one found in this port

Go through this list on your own diff. Each line is a real mistake a build and its tests did not catch.

**Sending and answering**
- **An invented safeguard.** Where Swift has no key, queue or retry, there is a reason. An ask to send has no key: a lost one leaves a card that lapses, which is safe.
- **Refusal read as success.** Life can answer HTTP 200 with `{"refused": …}`. Decode the outcome, never the status.
- **The same act twice.** One tap makes one key, on disk before the call leaves, reused by every retry and after a restart. A new key only after Life gave a result.
- **"May have gone" shown as "not sent", or offered again.** After the call left, silence means unknown. Only Life's record settles it.
- **Acting on a moved target.** Send what was on screen: `cardVersion` for a card, `goalsShown` for a goal, `seenUpTo` for a chat. A list number without the text it showed can hit another item.
- **A tap taken for typed words.** Tapped answers and typed words have different keys, and only typed words can approve a send or a deletion. Match the server's own pattern (`AskKey`).
- **Marked read while covered.** A page under a sheet, a dialog or another tab is not seen.
- **Late answers of an old pairing.** Capture the pairing before the call, compare it before you apply the result.

**Reading Life's answers**
- **An unknown shape dropped in silence.** When a block, kind or enum case is unknown, show its plain words. Decode one bad item without losing the list.
- **"All good" from a missing read.** Three states exist: known good, known bad, unknown. Unknown has its own words.
- **Two of a thing where the wire allows one.** An answer with two question blocks let a tap on the second answer the first. Find what the server and Swift do with the second, and test it.
- **Numbers in words.** Check 0, 1 and 2: "1 people" shipped to review.

**Android itself**
- **Rotation, process death, fold.** What is typed, chosen or half sent survives a rotation. It goes to disk only where the iPhone's does: words typed in a chat stay in memory, as on the iPhone.
- **State read before a suspension, used after it.** Swift's main actor lets other work in at every `await`, and so does a coroutine. Find the item again by its id after each call.
- **Compose state in logic** is fine (`mutableStateOf` in a model). `Context`, views and resources are not.
- **`remember` holding an old choice** after Life sent new values. Key it on the value.
- **Permission asked twice then never again.** Use `AskPermission`. Handle refused for good, and changed in system settings while away.
- **A notification answer on a locked phone.** Anything that acts needs the phone unlocked. Words follow the lock screen's privacy setting.
- **Background limits.** No background service start from the background, no exact alarm without its permission, a foreground service only of a declared type.
- **Intents from other apps.** An exported activity only navigates or fills a field. It never acts, and file names are words, never paths.
- **R8.** A class reached by name, reflection or native code needs a keep rule, or the release app alone breaks.

**Privacy**
- **A new recipient not named.** A page that says who gets data must list every provider a setting can choose.
- **Logs and crash reports with words in them.** Codes, counts and times only.
- **A library that reports home.** Unpack its binary and look for hosts before adding it. ONNX Runtime does this by default.

**The repo**
- **A clean rebase that is wrong.** After each rebase read what main changed in the types you use. Two bugs came in through conflict-free rebases.
- **Shared files.** Don't edit `apps/android/AGENTS.md`, `Pictures.kt`'s list or the inventory's header. Put the lines in your PR body under "For the coordinator".
- **Words that are inputs.** Tool help, refusals and prompt inputs are watched by gates. Leave the server's literal strings where they are.
- **Compose test text.** `tap("Goals")` needs that exact text on screen: scroll first, at large text too.

## Proof by kind of order

| Kind | Needed to land | Needed to call the row done |
| --- | --- | --- |
| Logic | The Swift cases ported and green, plus one test for each trap that applies | The same |
| Screen | Pictures light, dark and 200% text; TalkBack names; a wide window | Seen on a real phone |
| Sends, answers, pairing, stored data | Strict review of the exact head, plus tests for lost connection, restart, double tap, old pairing | One real use by the owner |
| Bluetooth, microphone, wake, alarms, push | Tests on made-up devices | A dated run on a real phone: model, Android version, what happened |
| Library or permission | Its size, hosts, licence, what a refusal looks like | The release build started |

Kotlin is compiled on GitHub, never on the shared Mac: `gh workflow run android.yml --ref <branch>` once when the order is finished, before
review, and again only after a red. Pictures: `android-pictures.yml`, once, when the look changed. One server test file
at a time through `tools/heavy.sh`.

## The report form

```text
PR <url>, head <full sha>, on <main sha>.
What a person can do now that they couldn't: <one or two sentences>.
Rows: <ids now present> / <ids still partial, and what is missing>.
Rules: <n> ported, <n> tests; skipped cases: <names and why>.
Proof: hosted run <id and result>; pictures <run>; not proved: <list>.
Differs from the iPhone on purpose: <list>.
For the coordinator: <AGENTS.md lines, shared files, issues filed, questions with a recommended answer>.
```
