# The plugin's approval card, and every voice [IMPLEMENTING]

Created: 2026-12-29
Branch: `t3/plugin-card-voices`, on top of `t3/live-voice-thread`
Drawing, approved by the owner on 29 Dec ("good… let's go"): `docs/design/2026-12-29-plugin-card-and-voices/index.html`
Work-Outcome: He can tell at a glance what a plugin he is asked about is, and pick any voice his provider has.

## Goal

1. The approval card of a plugin is today a wall of ids and permissions in an ordinary card. It becomes the drawn one: the plugin's tile, "Add Gemini Live?", its one line, three to five plain rows, Add plugin / Don't add; in the chat, a row with the same tile, "New plugin" and Review, then a tick.
2. The voice list holds all 2,150 voices of the provider, where he saw about 40: language first, then women or men, pitch and place; rows titled by how the voice sounds.

Done when, on iPhone, the Mac app and Android: the card and the row look as drawn for `gemini-live` and are still true for a plugin with other capabilities; the list scrolls smoothly with every voice, plays one, picks one, and says so when the filters leave none.

## Contract

**The card.** `submitOwnerRequest(…, held)` gains `plugin`, set only by `requestPluginApproval`. It is stored on the `asked` line and read out as `RequestForOwner.plugin`:

    { id, name, description?, appearance?, facts: [{ icon: "microphone"|"chat"|"memory"|"money"|"network"|"computer"|"tool", title, detail? }] }  // 1 to 16 facts

- It is not a field of `Ask`, which is strict: an agent, a connected app or the CLI that sends one is refused, so nobody can dress a card as a plugin's.
- Life writes the facts from the manifest, never the plugin (`pluginFactsOf`, one row per thing it receives, does or reaches; a capability or permission with no row of its own fails a test). For `live_voice`: "Hears you / Only while you talk with it", "Sees your Life chat / Recent messages and your contacts' names". Network: "Sends this to Google / With your own key" (a `googleapis.com` host reads Google, any other host is shown as it is). "With your own key" only when the manifest asks for a secret. A chat plugin's own address counts as network. Last, for a plugin with a command: "Runs on your computer / Add only plugins you trust", because permissions are declared, not enforced; a chat-only plugin runs nothing here and says nothing of it.
- The ids `allow` and `deny`, the settling in `answer-result.ts`, who may answer it (owner apps only) and the technical `context` stay. Labels become "Add plugin" / "Don't add" ("Turn on" / "Keep off" for `enable`). Never "Not now": Life reads those words as Later (`PUT_OFF_LABELS`), and his no would be hidden on some surfaces. The deny option's icon becomes `no`, the question "Add Gemini Live?".
- Stored shape: one optional field (category A, no migration). An older app ignores it and shows today's card from the same words.

**The voices.** `LiveVoiceVoice` = `{ id, name, detail?, language?, gender?: "female"|"male"|"neutral", pitch?: "low"|"medium"|"high", place?, age? }`, at most 5,000.

- No `language` = speaks any language (the 30 named voices). `name` is what titles the row: "Aoede", or the sound taken by the plugin from the provider's description ("Textured, resonant and soothing").
- The plugin maps Google's words; the apps filter and name languages with the system's own names, and never know the provider. The filter by the Language setting and its 12-voice cap go.
- The list opens on "Any language", or on the chosen voice's language. Filters are the app's, over the list it holds: no new request per filter.
- Reading the list stays one call; about 300 KB over the Mac link, kept by the app as today. Android reads it with its own larger limit (its plain reads stop at 32 KiB).

## Milestones

- C01 computer and plugin: contract, facts, voices, tests, docs (SECURITY.md, glossary, product, the plugin docs page and its reference).
- C02 iPhone and Mac: card, row, list (`LazyVStack` or `List`), shared code, both built.
- C03 Android: the same.
- C04 one independent review of the whole, static checks, land after `t3/live-voice-thread`, reinstall the plugin on the owner's computer (his tap).

## Not building

A search field, favourites, sound previews made ahead of time, a fake live preview per filter, an "update" variant of the card, enforcement of plugin permissions (a sandbox is its own project).

## Plan review

Independent (gemini-4-neon, 29 Dec): blocking with three findings, all taken above: the "Not now" label, Android's 32 KiB limit, and facts untrue or too many for other plugins. Nothing dismissed.
