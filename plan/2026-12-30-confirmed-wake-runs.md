# A confirmed "That was me" runs its request; Live voice settings [IMPLEMENTING]
Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/fix-voice-settings-and-wakes

Two outcomes the owner asked for on 30 Dec 2026:

1. After "That was me" on a "Hey Life" that Life refused for its voice, the request in it is processed. Today the tap only teaches the voice. This replaces "No confirmation releases a request" (`2026-12-21-owner-voice-first-use.md`) for this one tap.
2. The ChatGPT Live voice page works and looks finished: every filter finds its voices, the accent is ChatGPT's blue, Liquid Glass, loading states and transitions.

## Cause

1. `hear` ends an unidentified wake as a final refusal with no words, and never lets an owner answer (`basis: "owner"`) verify a wake. The thread's control calls the voice server's `/owner-voice/confirm` alone. Nothing links that yes back to the refused ask.
2. `OPENAI_REALTIME_VOICES` names no gender, while both apps draw five hardcoded chips, so four or five of them can only find nothing. The green is the plugin's own `appearance.accent`.

## 1. One tap, one release

- A new alone-going part of `ask_life`, `confirmVoice: { entry, start, end }`, from his paired phone only (`isHisPhone`, like `ringing`), handled in the gateway. The turn comes from the refused entry's own ledger ask, never from the phone. One call: confirming first and asking second would lose the request if the phone dropped in between.
- The host: entry → its ask, which must be a voice refusal (`isVoiceRefusalAsk`); `confirmOwnerVoice`; reads the store caught up and requires the wake turn to be his now ("answered" may mean someone else); rebuilds the request with the hearing's own rules (`readHeardTurns`, `takeOutPressed`, `spansIn`, `continuationSpanAt`), so deleted words, other people's words and pressed words stay out; appends one ledger `ask`.
- That line keeps the wake's true turn `ref` (deletions and cuts are matched by it) under its own id, `askIdOf("confirmed:" + ref)`, with `ownerConfirmed: true`. The refusal stays as history. The normal intake then dispatches it, so a crash or a lost reply runs it once, and a second tap adds nothing.
- The tap replaces the voice check only. No "Hey Life" in the words: the voice is learned, nothing runs. An unknown voice after the wake stays in under `voice.heyLifeCheck` = `wake`; under `everything` it refuses the release, as the phone's live path does.
- It always runs with `isPartlyUnconfirmed`, so a message it asks for waits for his Send. The prompt says it was refused first and confirmed later, so the main session can see he already repeated it.
- Already asked by a press, his tap in the bubble or the twin recording: nothing is asked. The twin check also reads confirmed ids, so the other recording can't ask it later.
- Pendant "Maybe you", the voices page, setup and the command line still teach only. A late name alone still releases nothing.
- Answer: `{ state: "added" | "refused", reason }`; it never claims the request ran, since a crash between the two is healed by the next tap. The voice server slow to catch up: a retryable error, and the phone goes back to its pill, since the same tap is safe to repeat.
- Phones: the thread's control uses this call; same "Is this you?", "Me", "Voice updated"; then the thread is read again and the request shows as an ordinary pendant bubble. Kept for iPhone and Android. The Mac app has no confirm control (its voice access is read-only).

| Input | Result |
| --- | --- |
| Refused wake, confirmed, "Hey Life" in its words | runs once |
| Same tap again, or its retry | nothing more |
| Turn already someone else's | refused, nothing runs |
| Not a voice refusal, unknown entry | refused |
| No "Hey Life", or deleted words | voice learned, nothing runs |
| Press, bubble tap or twin already asked | voice learned, nothing more runs |
| Refused follow-up words (continuation) | run once as a continuation |
| Mac app, connected assistant, agent | refused |

Settled by the independent plan review (30 Dec):

- A `voiceUnknown` silent end can be confirmed too: the drop of asks that follow a shown end exempts `ownerConfirmed`.
- Every reader of an ask by its turn finds the confirmed line over its refusal in the one shared lookup (`readAsksForRefs`). Hey Life readiness still counts the refusal as missed.
- Whose turns go in: the wake turn must be his now; his other turns, recognized or answered, go in; an unknown voice goes in under `wake` and refuses under `everything`; anyone else's stay out.

## 2. Live voice settings

- Genders on the ChatGPT voices. OpenAI publishes none, so they are judged from the pitch of its own samples (Ballad, Verse and Shimmer are the least certain). A chip shows only when it finds some of the chosen language's voices and leaves some out, on iPhone, Mac and Android, so no plugin can offer a filter that finds nothing. With no voice naming a language, the language button goes: it can only say "Any language".
- Accent: ChatGPT's blue (`#0285FF`, from its own stylesheet).
- Liquid Glass chips and controls, Life's spinner while voices load, animated filter, list and selection changes, Reduce Motion. Existing components only.

## 3. Old words credited to him later are no new ask

On 30 Dec, teaching his voice credited week-old recordings to him. The watcher heard that conversation again and asked words said after a wake of 23 Dec as its follow-up. The follow-up was tied to the right old wake; the fault was asking it a week late. The new tap teaches his voice too, so it could cause the same.

- A queued hearing remembers when the feed queued it (`queuedAt`), through waits and retries; a restart counts from when its newest words arrived. `hear` asks no unasked span whose newest words Life first got more than 10 minutes before that (`LATE_NAMING_MS`, as far back as a restart hears).
- Unchanged: a late upload, an outage, a failed transcript and a restart still ask, however old the words. A name that comes within 10 minutes still asks.
- The confirmed wake is asked by its own path, so this never holds it back.

## Checks

- Server tests for each row above, through the real feed harness (`spoken-and-told-asks.test.ts`) and the connector (`mcp-main-session.test.ts`). "Late naming never reactivates" keeps passing.
- Kit, LifeWire and Android unit tests for the confirm outcome, retry and the chips.
- One look at the changed page on iPhone. No real send, no replay of the owner's own request.

## Milestones
- [x] Release · A confirmed refusal runs once
- [x] Phones · iPhone and Android use the one tap
- [x] Voices · Filters, blue and polish
- [x] Rules · Docs, glossary and the dated ruling
- [x] Replay · Old words credited later stay quiet
- [ ] Land · Review, gates, merge
