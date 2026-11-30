# Profile · 1 December 2026

[Open the comparison](index.html). Choose any of 35 states, dark or light, and compare three directions side by side or one at phone size. Scroll inside each phone. Everything is fictional, and the interactions are local to that phone preview. This is a design proposal, not a pick or a Swift port.

## Recommendation: A — A person, not a dossier

The profile answers a tap on someone's face. A makes recognition effortless: large circular picture, name and relationship, then the asks and matters in the order they need attention. Life's reading follows as short, clearly named sections. Details and the round contact buttons follow only when known. It feels like asking Life about a person rather than opening an address book.

| A · Personal | B · Compact contact brief | C · Portrait in words |
|---|---|---|
| Centered 96-point face and name; bare matter rows; short reading sections; details and centered app marks last | Compact leading face; matter rows with marks; contact buttons and two-column facts directly after open matters; reading last | Name first, face trailing; compact matter rows with right-hand needs-you labels; editorial reading with a leading sentence and inline headings; contacts and aligned facts |
| Best for recognizing someone and reading without effort | Best for looking up how to reach someone, once open work is seen | Best for a continuous account of where things stand |

The three directions vary hierarchy and composition, not the brand or the information. The count, pendant, ask field, turn caption, item states, and notice design remain the same because those decisions are already picked.

## Coverage

All states are defined in [states.js](states.js). The profile is one turn in the pager, threaded or mix layout; there is no new sheet, navigation stack, or tab.

| Family | Scenes and behavior |
|---|---|
| Identity | Person with picture, initial fallback, organization with its own picture or initials, long name and relationship, name only |
| Open asks | Several folded; one automatically opened; multiple asks may unfold in place; recommended and alternative answers, Later and Undo, answered and failed answer; queued, under way, waiting, settled and outdated live rows |
| Open matters | First three in pressing order; one opens at a time directly under the selected row. With an ask, just a reading, goal before a generated reading, neither, opening, failed, unreachable, stale and lost pairing. The rest of the profile remains |
| Generated situation | Where things stand, coming up, last time, Life's inferred reading (blue); omitted when unknown |
| Known details and reach | Birthday, home, work, family and extra handle; no details, no contact accounts, multiple accounts on one app, phone fallback. Round app marks with accessible app-and-account names; no messages sent by their tap |
| No work | Quiet profile and sparse profile omit absent sections without inventing an “all clear” line |
| Profile read | Opening, failed, Mac unreachable, not paired, cached reading after error or Mac loss, refreshing a known reading. A failed read does not pretend to have new facts |
| Tell Life | Only on an opened item; approved cream armed pill and joined bar/field (join B). Cancel or enter words; the preview shows the prefixed next turn text, without connecting to Life |

The first three matters follow `PersonNow.openShown(isAll: false, all: nil)`. Other matters remain reachable by asking Life, not via another screen. The profile does not expose the directory's raw members, domains, picture-choice or pagination fields that `ProfileView` does not show. The regular phone shell is drawn; Duo control positions and the thread's pager/threaded/mix mechanics are existing common components, not new profile choices. App marks are the existing iOS assets (Messages, WhatsApp and Gmail); the face and organization picture are invented illustrations. Two accounts for one app have the same mark as picked, with distinct accessible names (also tooltips in this board).

## Library and implementation handoff

The board composes `ItemRow`, `AskCard`, `QuestionBlock`, `StepsLine`, `EdgeView` and shared marks from the design system. Layout and semantic tokens only; the shared library is unchanged. The single ask remains a card, the others bare rows with the same controls below the row when opened. No new answer-block kind or styling payload.

The missing counterparts are small compositions of existing app concepts, held locally here because this exploration is restricted to its dated folder:

| Planned library counterpart (not yet in library) | Data |
|---|---|
| `Profile/ProfileView.js` | Resolved profile: party, asks, running matters, situation, details, reach; read phase and last reading |
| `Items/Face.js` | Party name, optional picture, size |
| `DesignSystem/NetworkMark.js` | Network, with accessible account title |
| `Thread/SituationView.js` | The generated situation parts as written |
| `Thread/LinkUnfold.js` | Matter ref and resolved reading/goal, checks and read phase |
| `DesignSystem/NoticeBlock.js` | Title, optional consequence |

The fixture is resolved presentation data, not a proposed connector response: `LifeBlock.profile` names a ref, `PersonNow` is its read, the ask refs resolve to live `ItemRow` data, and `SituationPart.markdown` supplies the overview. The fixture's picture paths and heading/inference fields exist only to draw known content at comparison time. Production actions use the existing store and proof of each tap. The stale/unreachable/not-paired treatments are proposals for the corresponding `ReadState.Shown` cases (the current `ProfileView` and `MatterPage` do not distinguish all of them); no new read or action is implied. A failed answer keeps the original ask. A queued answer rechecks before applying. No retry sends a message.

Sources: [life-design brief](../../../.claude/skills/life-design/SKILL.md), [decision history](../philosophy.md) (especially Profiles, 26 Nov, 29–30 Nov), [Into the chat](../2026-11-29-into-the-chat/index.html), [Tell Life, join B](../2026-11-30-tell-life-about-this-v2.html), [earlier rough profile](../2026-11-30-undesigned-areas/profile.html). Swift grounding: `Lifelog/Profile/ProfileView.swift`, `Thread/AnswerView.swift` (SituationView, LinkUnfold, MatterPage), `Items/ItemsBlock.swift`, `Items/ItemRow.swift`, `Items/Face.swift`, `DesignSystem/NetworkMark.swift`, connector `People.swift`, `Matter.swift`, `ReadState.swift`.

## Rendered previews

| Screen | Dark | Light |
|---|---|---|
| Full profile | [Dark](previews/dark-full.png) | [Light](previews/light-full.png) |
| Full profile, scrolled | [Dark](previews/dark-full-bottom.png) | [Light](previews/light-full-bottom.png) |
| Single open ask | [Dark](previews/dark-single.png) | [Light](previews/light-single.png) |
| Inline matter, opened | [Dark](previews/dark-matter-open.png) | [Light](previews/light-matter-open.png) |
| Inline matter, middle of its content | [Dark](previews/dark-matter-open-middle.png) | [Light](previews/light-matter-open-middle.png) |
| Inline matter, scrolled | [Dark](previews/dark-matter-open-bottom.png) | [Light](previews/light-matter-open-bottom.png) |
| Live item states | [Dark](previews/dark-live-items.png) | [Light](previews/light-live-items.png) |
| Live item states, scrolled | [Dark](previews/dark-live-items-bottom.png) | [Light](previews/light-live-items-bottom.png) |
| Organization | [Dark](previews/dark-organization.png) | [Light](previews/light-organization.png) |
| Name only | [Dark](previews/dark-sparse.png) | [Light](previews/light-sparse.png) |
| Cached profile, Mac away | [Dark](previews/dark-stale-offline.png) | [Light](previews/light-stale-offline.png) |
| Read failed | [Dark](previews/dark-failed.png) | [Light](previews/light-failed.png) |
| Tell Life armed | [Dark](previews/dark-tell-life.png) | [Light](previews/light-tell-life.png) |
| Long name and details | [Dark](previews/dark-long.png) | [Light](previews/light-long.png) |
| Long details, scrolled | [Dark](previews/dark-long-bottom.png) | [Light](previews/light-long-bottom.png) |
| Later and Undo | [Dark](previews/dark-later.png) | [Light](previews/light-later.png) |

All 210 combinations (35 states × 3 directions × 2 themes) were rendered in an isolated desktop browser and visually inspected, including the bottom of long turns. Fixed light-theme mark contrast, portrait rendering, redundant row labels, cramped secondary actions, a long detail wrapping, and the Tell Life join. Re-rendered corrected states. All combinations passed horizontal overflow and enabled-control size checks at 375-point viewport width; a landscape larger-browser-text smoke check also passed. Exercised an alternative answer, matter open/switch, Later/Undo, Tell Life and contact preview in each direction. Design checks run against this worktree only; no real Life, owner data, or phone used. Native Dynamic Type, actual pairing, access to contacts and physical-device screenshots remain unverified, as this is a design-only proposal.
