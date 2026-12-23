# One entry per app

Status: [PLANNED]. Base `8d756a99e2`. Branch prefix `soc/`.

## Goal

The owner, 23 Dec 2026, on "how to bring down" the number of files it takes to add one more thing: "Make sure there's no regressions and functionally everything stays the same but everything is just cleaner."

Adding a chat network touches about 30 files, a data source 9 to 12 ([second audit](../docs/plans/2026-12-22-separation-of-concerns/report-2.md)). Most repeat a fact the network's or source's own entry could say. After this: about 5 for a network, about 4 plus its reader for a source.

**Same behaviour is the first acceptance check.** No word, order, colour, link, refusal or stored value changes. Anything found wrong on the way is reported or filed, not changed here.

## Shape

The entry exists already: `NETWORKS` (`sources/shared/networks.ts`) for a bridged network, `Descriptor` (`sources/shared/contract.ts`) for every source. Extend those two. No new registry, no plug-in loader, no runtime discovery.

- The server reads the entry at run time.
- Files another program reads (settings JSON, Swift, Kotlin) are written from it by one generator, `scripts/gen/source-lists.ts`, with a test that fails on a stale file, as `life-icons.ts` does.
- A layer that may not import `sources/` is given the values by its caller.

## Proof of sameness

Each PR starts with a commit that only adds a test holding today's values as literals, passing on main. Later commits may move code but not edit those literals. Lists: overview map (every field, in order), activity names and nouns, send guard decisions per network site and app name, setup words, bridge usage text, bridge process names, settings choices, Windows marks, and on the phone names, app links, reconnect words, receipt signs, colours and marks per network.

## Steps

### 1. Server

| Today | After |
| --- | --- |
| `host/status/source-nodes.ts` `MAP_SOURCES`, `IMPORTED`, `UNCOUNTED`, `NEW_WORDS` | `Descriptor.overview`: about, group, icon, name if it differs from the label, noun, order; the three sets become its fields. `NOT_ON_MAP` stays derived: no `overview` |
| `host/status/activity-words.ts` source rows of `SOURCE_NAMES`, `SAVED_NOUN` | Same descriptor field; non-source rows ("contacts", "google accounts") stay |
| `agent-service/runtimes/send-guard.ts` site and app patterns | `NETWORKS[].guard { apps, sites }`, required; non-bridged ones (Mail, Messages, Beeper, Signal) stay in the guard |
| `wire/settings/messaging-words.ts` `methods`, `scan` | `NETWORKS[].signIn`; assembled where the setup catalog is answered |
| Name unions in `network-sign-in.ts`, `resource-sample.ts`, `bridge-command.ts` | `Network["name"]` |
| `wire/settings/setting-rows.json`, two lists | Written by the generator |
| `host/windows/overview/overview-page.ts`, `overview-draw.js` | One list of marks in the page file; the drawing file asks for a mark by name |

The send guard is a safety path. Its decisions stay identical, including that Instagram and LinkedIn are absent from its app names (issue #4820, item 4). The entry makes that visible as an empty list. Closing it changes behaviour, so it is the owner's to pick afterwards.

### 2. iPhone, Mac, Android

- The generator writes one Swift file in `LifeWire` and one Kotlin file: each network's name, label, app link, reconnect words.
- `NetworkName`, `NetworkReconnectWords`, `NetworkMark`, `ContextMarkdown`, Mac `IntegrationIcon` and Android `NetworkName` read it.
- Colours, bubble look and receipt signs are the phone's own design. They stay hand-written and keep their fallback for a network without one. They are not required to add a network.
- `LSApplicationQueriesSchemes` must be a literal in `project.yml`: a test compares it with the generated links.

### 3. The lock

- A test adds a made-up network, "pigeon", to a copy of the entries in memory and checks that the map, activity, guard, setup words and generator output all include it with no other edit.
- `source-names.test.ts` also refuses a branch on `id`, `network` and `startsWith`, and a hand-written list of two or more network names outside `sources/` and a short reasoned allowlist.
- `sources/README.md` "Adding a source" rewritten to the real steps, plus "Adding a chat network".

## Not doing

Cloud transcription, answer blocks, AI provider facts, a plug-in loader. Stored source names, the archive and settings values are untouched. No migration.

## Checks

- The sameness tests, unedited after their first commit (`git log -p` on the file shows it).
- Focused tests of each changed file, gates for layers, names and folder order, `lint:changed`.
- Hosted: `linux` once for step 1; `apple` and the Android workflow once for step 2, since Swift and Kotlin are not built on the Mac.
- Independent review of this plan, then of each PR. Step 1 is strict (send guard).
- Not provable here: the installed apps and a real phone. The generated Swift reaches the phone with the next app update.
