# One entry per app

Status: [DONE] once #5211, #5213 and the lock land. Reviewed twice; the second review (`505098fbf8`) asked for the pinned expressions and the two drift entries, both in. Base `8d756a99e2`.

## Goal

The owner, 23 Dec 2026, on bringing down how many files it takes to add one more thing: "Make sure there's no regressions and functionally everything stays the same but everything is just cleaner."

Adding a chat network touches about 30 files, a data source 9 to 12 ([second audit](../docs/plans/2026-12-22-separation-of-concerns/report-2.md)). Most repeat a fact the app's entry could say.

**Same behaviour is the first acceptance check.** No word, order, link, refusal or stored value changes. Anything found wrong on the way is reported or filed, not changed here.

## Shape

Extend the two entries that exist: `NETWORKS` (`sources/shared/networks.ts`) for a bridged network, `Descriptor` (`sources/shared/contract.ts`) for every source. No new registry, no loader. A value that differs from the label stays its own field: nothing is derived that is not equal today.

## Proof of sameness

`agent-service/runtimes/app-lists-record.test.ts` and its `.json`, recorded on main before any change: the map as a whole and each source in 320 states, activity words, guard decisions by site and app name, process groups, settings choices, setup words, Windows marks. Moving code may not edit the `.json`. Step 2 adds the same for the phone as literals in a Swift test, the three missing reconnect links included. Both go when the plan is done, except cases worth keeping.

## Step 1. Server (strict: send guard)

| List | Change |
| --- | --- |
| `MAP_SOURCES` (`source-nodes.ts`) | `Descriptor.onMap`: about, group, icon, name, noun, order, or `false`. Required on every descriptor and in the `satisfies` clause of `NETWORKS`, so forgetting it does not compile. The bridged noun and group are the builder's. `NOT_ON_MAP` goes |
| `SOURCE_NAMES`, `SAVED_NOUN` (`activity-words.ts`) | A separate optional `Descriptor.activity`: name, saved noun. A bridged network's noun is "<label> conversation". Rows that are no source (contacts, Google accounts, OpenRouter) stay |
| App and site patterns (`send-guard.ts`) | `NETWORKS[].guard { apps, sites }`, required. Mail, Messages, Beeper, Signal stay in the guard. Both assembled expressions are pinned to today's source and flags, alternative order aside. Instagram and LinkedIn keep an empty `apps` (issue #4820, item 4): closing that is a behaviour change and the owner's to pick. `networks.ts` stays free of run-time imports, tested, since the hook refuses everything if it fails to load |
| Name unions (`network-sign-in.ts`, `resource-sample.ts`, `bridge-command.ts`) | `Network["name"]` |
| Two `choices` arrays (`setting-rows.json`) | Written by `scripts/gen/source-lists.ts` in `SOURCE_NAMES` order, from the label or an explicit `settingsLabel` (Apple Mail, Apple Photos, Apple Notes, Agent reports). Nothing else in that file is touched; a test fails on a stale file |
| Bridged rows in `copier-tests`, `source-query-plans`, `source-metadata-query-plans` | Built from `NETWORKS`; same expected plans, no baseline loosened |

Kept as they are: the `id` branches in `source-nodes.ts` (one source's own wording, not a list to add to), setup's sign-in words (`other` already covers an unlisted network), and the Windows mark lists and `release.yml` (their imports and names must be literal). One test compares the last two with `NETWORKS`, so a missing one is named.

## Step 2. iPhone, Mac, Android

The same generator writes the network names to one Swift file in `LifeWire` and one Kotlin file. `NetworkName` (phone, Android), `NetworkMark.ownMarks` and Mac `bundledMarks` read them, and keep their own extra rows (iMessage, Gmail and Mail as "Mail", Google, iCloud, OneDrive).

Kept by hand, as the phone's own design, each with its fallback today: colours, bubbles, receipt signs, reconnect links and words, `KnownProduct`. `ContextMarkdown` does not depend on `LifeWire` and keeps its list. `project.yml`'s link schemes stay literal; a test checks each `chatOpenOf` and `appOpenUrl` scheme that is there today is still there.

## Step 3. The lock and the count

- `source-names.test.ts` refuses a comparison with one of the `NETWORKS` names outside `sources/`, whatever the variable is called, `startsWith` included. Existing ones are fixed or listed with a reason.
- One test loops over the real `NETWORKS`: each is on the map, in activity, in settings, in the generated files, marked on Windows and packaged.
- `sources/README.md`: the real steps for a source and for a network.
- Count again by tracing, and report the true number. Expected for a network: about 6 code files and a logo, plus the privacy note and docs. For a source: about 4 plus its reader.

## Not doing

Cloud transcription, answer blocks, AI provider facts, a plug-in loader, a made-up network in tests. No stored name, archive or settings value changes. No migration.

## Checks

- The record passes unedited after every commit that moves a list.
- Focused tests of changed files, gates for layers, names, folder order and the behaviour baseline, `lint:changed`.
- Hosted once per PR, on the final head: `linux` for step 1, `apple` and Android for step 2.
- Independent review of each PR.
- `behaviour-baseline` pins `MESSAGING_APPS` and `MESSAGING_SITES` as literals: two entries in `approved-drift.json`, citing the owner's goal above and the pinned-expression test.
- Not provable here: installed apps, a real phone, a Windows PC.

## The count, by adding a pretend network

| Files edited by hand | Before | After |
| --- | --- | --- |
| Code and settings | 18 | 6: `source-name.ts`, `networks.ts`, `overview-draw.js`, `overview-page.ts`, `release.yml`, `project.yml` |
| Tests | 4 | 2, on purpose: the send guard's patterns and the order of the chats |
| The mark's images | 4 | 4 |
| Docs | 3 | 3 |

29 became 15. One command writes three more, and XcodeGen writes `Info.plist` from `project.yml`. Not done as one loop: the entry's required fields, `source-lists.test.ts` and `network-lists.test.ts` already cover each list between them.

The trial also found the list writer failing on any real change, and Android's Messaging arriving with a second copy of the names; both fixed. The record of behaviour matched to the end and is retired; the guard's patterns stay pinned in `send-guard.test.ts`.
