# Design tool: an "In code" catalog, one HTML design system, sync statuses (30 Nov 2026)

Owner's picks: 1A (six sync states), 2B (Storybook-like controls: one form field per parameter, generated from the JSON schema: text, number, list, on/off, pick-one; checked against the real zod schema, no AI), 3A (older explorations stay as history, capped and not ported), 4A (the site opens on Home with the sync counts).

## What exists (evidence)
- **Designs app:** `apps/design`. Vite and React; routes are `#/<path>` plus `brand`, `components` and `glow` (main.tsx:40-42,80). Tabs come from the README's `##` sections (catalog.ts:46). main.tsx is 764 lines.
- **Components page:** crops an iframe of App v4 (components.tsx). Its list is `docs/design/components.json`: 18 groups, 84 variations, 10 leftOut. `scripts/design-components.test.ts:43-85` ties variations to scenes and parity rows.
- **Parity:** `scripts/parity.ts`. A row is a prototype scene plus an XCUITest flow; green is defined at :450-458; status is `filled | not built` (:178). `board.json` is not committed. 0 of 82 rows were green on 27 Nov. Runs daily at 19:00; the gate re-runs green rows.
- **What the host makes the phone show:**
  - the 11 server lists in `scripts/ask-coverage.test.ts:96-108`, the Swift views that draw them (:36), and `fixtures/ask-coverage.json`;
  - wire fixtures in `apps/lifelog/fixtures/wire/life/`;
  - `answer-blocks.ts` `BLOCKS`;
  - `SettingChange` (core/settings.ts:393);
  - `PHONE_SETTINGS` (records/main-session-wire.ts);
  - push kinds (core/push.ts:28);
  - `host/network-sign-in.ts`;
  - Swift-only: `EdgeState` (EdgeView.swift:6), phone turns (ThreadTurns.swift:15-22), out-of-reach.
- **Elsewhere:** `z.toJSONSchema` is used at host/events.ts:348. Swift Debug catalog: Catalog.swift. Swift caps test: scripts/design-system.test.ts.
- **HTML pages:** each has its own `<style>`; about 500 raw colours in all (App v4 alone: 621 style lines, 161 colours).
- **Proposals and picks are scattered:** the README "Explorations" tab, design-lab `choices.json` plus localStorage, `2026-11-26-lab-decisions.md`, inline picks, `philosophy.md` decisions, `parity-verdicts.json` ({}).
- **Glossary:** "catalog" already means the answer blocks' version, so it can't be reused.

## 1. Layout of the tool (six sidebar sections; every existing hash URL keeps working)
1. **Home** (`#/`): sync counts, latest designs, proposals waiting on a pick.
2. **The app's design:** App v4, Rulebook, Sources of truth, Philosophy.
3. **In code** (`#/in-code/<group>/<kind>`): Answers, Asks & cards, Items, The thread (lines, layouts, phone turns), Settings, Notifications, The edge, Connection.
4. **Sync** (`#/sync`): the same entries filtered by status, each with its parity rows.
5. **Design system** (`#/brand`, `#/glow`, `#/components`): tokens, edge, the HTML library with props, states and Swift name.
6. **Proposals** (Explorations renamed): Open, Picked, In App v4, Set aside.

## 2. In code
- **The list:** a "shown kind" is one thing the host or agent can make the phone show. `scripts/shown-kinds.ts` holds the one list, moved out of ask-coverage and extended with PHONE_SETTINGS, SettingChange, push kinds and NetworkSignIn. Swift-only kinds are parsed from Swift source by regex. ask-coverage, the designs app and the entries test all import it.
- **Parameters:** a `virtual:shown-kinds` Vite module runs `z.toJSONSchema` at server start; nothing generated is committed.
- **Each kind's page:**
  - a parameter table;
  - an example (a wire fixture by default) in a JSON box, validated by the endpoint `/__shown-kinds/check` with the real zod schema;
  - a live render from library components in a shadow root;
  - its progressive-disclosure states (row, folded, unfolded, item states, ask/answered/skipped/Later, main-session lines, page-sized answer, threaded/pager/mix);
  - its sync chip, parity rows, and "Open in App v4".
- **Entries:** `docs/design/shown-kinds.json`, one per kind: title, group, component, example, states[] (scene, part), parityRows[], planned.
- **Check:**
  - every shown kind has an entry, and none is stale;
  - parityRows ids exist;
  - every App v4 scene belongs to a state or to leftOut.

## 3. Sync status: computed, never typed (`syncStatusOf`); an entry takes its worst row; the chip shows "checked N h ago"
| Status | When |
|---|---|
| Designed, not built | design state exists; drawnAs misses or row `not built` |
| Life sends it, the app can't show it | in ask-coverage.json with `lacks: view` |
| In the app, no design | drawnAs hits, no component |
| Not compared yet | both exist, no filled row |
| Differs (looks / works / taps / your "not right") | filled, not green |
| Matches | all rows green |

- **Colours:** `--ok` for Matches, `--flag` for Differs and can't-show; all others muted.
- **components.json's `next` and `waiting`** become `planned` notes.

## 4. The HTML design system
- **The library:** `docs/design/system/`. `system.css` imports tokens.css and absorbs components.css and App v4's shared rules. One ES module per component in its Swift view's folder (`<Folder>/<Type>.js`), `render(props) → HTML string`. Props are the shown kind's JSON shape.
- **Names:** one per component, the Swift type's name. A test checks each component's folder and name against its Swift view's (`<Folder>/<Type>.swift`), or against a `newComponents` list.
- **`scripts/design-html.test.ts`:**
  - per page outside system/, raw colours, raw px, `<style>` lines and library class overrides are capped, and caps only go down;
  - pages dated on or after the cutover get 0, except a small layout-only style;
  - `apps/design/src` stays at 0.
- **Composition rules:** pages compose and never restyle; a part used twice moves into the library; a missing part is a proposed new component.

## 5. Zero data loss
- **Nothing in docs/design moves;** all hash URLs stay valid.
- **components.json → shown-kinds.json:** by `scripts/migrate-components.ts`, with a test that every variation field and every leftOut reason reappears. Then components.json and components.css are deleted and their 4 links rewritten.
- **Proposals:** README rows with a "Where it stands" column from a fixed list (catalog.test.ts). Picks stay as dated lines in philosophy.md; Picked and In App v4 rows link them. `choices.json`, `lab-decisions.md` and `parity-verdicts.json` stay. Remove the lab's dead claude.ai store write.
- **Before and after Bundle 4:** compare prototype shots (`bun run parity --no-app`).

## 6. Bundles (standard tier, no strict paths)
| # | Bundle | Needs | Lines | Deletes |
|---|---|---|---|---|
| 1 | shown-kinds.ts, syncStatusOf with its test, migrated shown-kinds.json, this plan committed | — | ~1.2k | ask-coverage lists, components.json, old design-components asserts |
| 2 | HTML library: 8 blocks, item row and states, ask card and parts, draft, sent and steps lines, settings block, edge, card notification; design-html caps; name check | 1 | ~2.8k | components.css |
| 3 | Designs app rewrite: shell.tsx, pages/*, Home, In code, Sync, Proposals chips, virtual:shown-kinds, check endpoint | 1, 2 | ~2.5k | most of main.tsx, crop page status code |
| 4 | App v4 onto the library, then turn by turn v3 and into the chat; prototype-shot guard | 2 | ~2.5k | v4 duplicated CSS (621→<100), iframe crops |
| 5 | Proposals column, lab cleanup, glossary and README (small) | 3 | ~200 | dead lab store path |

## Glossary lines
- **shown kind:** One thing Life's host or agent can make the phone show, from the server's and the app's own lists (`SHOWN_KINDS`, scripts/shown-kinds.ts). Not a card's kind, not the answer-block catalog.
- **sync status:** How a shown kind's design and the app stand (`syncStatusOf`), from the parity board and ask coverage, never typed.
- **design component:** One part of Life's design system, one name in Swift and in HTML: its module at `docs/design/system/<Folder>/<Type>.js` mirrors its view at `apps/lifelog/apps/ios/Lifelog/<Folder>/<Type>.swift`.
- **proposal:** A dated design not yet in App v4 (README "Proposals"), with where it stands. Its picks are dated lines in philosophy.md.
- **designs app:** The viewer at designs.ericedouard.com (apps/design).
- **parity row:** One App v4 scene beside the app's flow reaching it (`ROWS`, parity.ts).

## Debt plan
- **Tier:** standard.
- **Shape:**
  - one list of what the phone can show (scripts/shown-kinds.ts);
  - one status function;
  - one HTML component source (docs/design/system/).
- **Net lines:** about +9.2k / −3.5k.
