# Live voice is part of Life [IMPLEMENTING]

Created: 2026-12-30
Updated: 2026-12-31
Branch: `t3/first-class-live-voice` (plan)
Status: approved by the owner on 31 Dec 2026; independent plan review passes at 020d783cc2
Work-Outcome: The owner starts, holds and ends a live conversation with his voice alone, with nothing to install and nothing lost from today.
Replaces the plugin decision of `plan/2026-12-29-live-voice.md`. Keeps the behaviour of `2026-12-29-live-voice-thread.md`, `2026-12-29-plugin-card-and-voices.md` (its voice list) and `2026-12-30-smooth-live-voice.md`.

## Goal

The owner, 30 Dec 2026: Gemini Live and GPT Live "stop being plugins" and become "first class functionality of life"; "when I say goodbye or okay hang up now or anything like that", the system hangs up; another wake-word request calls it back; "at least full functional parity and user experience parity", never a regression.

Done when, on iPhone, the Mac app and Android, with either provider:

1. He says he is finished, in his own words and in English or French, and it hangs up. It does not hang up when he only mentions hanging up.
2. "Hey Life, let's talk" starts another conversation after that.
3. Every line of the parity list below holds.
4. No Live plugin is installed, approved or listed, and no code of the plugin path is left.

## What is true today

- **Hanging up by voice was built and works with ChatGPT.** Measured on 31 Dec with spoken, made-up audio on `live-voice.v4`, 60 different phrases said twice: ChatGPT 60 of 60 endings and 60 of 60 near-misses right; the prompt he had on 29 and 30 Dec, 30 of 30 endings. Gemini 55 of 60 endings: in the five misses it says goodbye and never calls the tool. No wrong hang-up with either.
- **It has never happened in his real use.** The host log holds 13 conversations that ran on 29 and 30 Dec: 13 ended with reason `owner`, 0 with `goodbye`. `owner` covers the End button, a stream lost before it was ready and a phone no longer paired, so the log cannot say whether he asked.
- **A goodbye cannot be taken back.** Once `end_conversation` is called nothing clears it (`pendingGoodbye`, both plugins): "oh wait, one more thing" is cut off.
- **He cannot hear that it hung up.** The end has no sound of its own.
- **Live opens only on a phone whose app is in front** (`RootView.startLiveVoice(askedIn:)`, `App.kt`). Otherwise the answer's notification starts it on a tap. iOS refuses to open a microphone from the background.
- Each provider is a separate program of 1,200 to 1,300 lines with its own copy of the turns, ticks, questions to Life and goodbye. A fix is made twice.
- Changing provider means turning one plugin off, the other on, and an approval.
- What a conversation costs is recorded nowhere: neither plugin reads the usage its provider reports.
- With the phone locked, nothing on the Lock Screen shows or ends the conversation.

## Landing beside this plan

All on main on 31 Dec 2026. The build starts from there, and the move keeps what they do.

- #6798: the bar says "Connecting" until the voice can hear.
- #6799: the host holds a lost conversation for 60 s, the phones show "Reconnecting" and resume it. A resume of one that really ended (goodbye, End, idle, off, replaced) is told so and starts nothing.
- #6800: a voice lost after 10 s of work is replaced by a new one with the latest exchanges; one that stops sooner says why. The 5 min idle limit carries over.
- #6807: a stalled reader is a lost connection, and an update waits while `live-voice.lock` is held.
- #6797: prompt `live-voice.v4`. It hangs up well (above), so this plan changes no prompt.

An installed plugin is a copy that a Life update does not replace. What V01 changes must therefore live in the host, never in a plugin.

## Shape

One conversation core and two thin adapters, inside the server. The phones keep the same routes and the same stream.

```
phone or Mac app  ⇄  host/http/live-voice-*   ⇄  host/http/live-voice/session⇄  openai.ts | gemini.ts
(unchanged)          who, when, news, screen     turns, ticks, asks, goodbye     socket and message format only
```

- `host/http/live-voice/contract.ts`: what an adapter does (open, hear, read, give context, answer a tool, cut, close, list voices, sample) and what it reports. `session.ts` holds everything the two plugins repeat. The manager passes in Ask Life and the name lookup as functions. Not in `models/`, where a call to a model may hold no tools (`life/no-tools-in-model-calls`): a live voice needs three. Its keys and choices are in `core/live-voice-providers.ts`, which every folder may use, so no folder gained a new import permission.
- The manager in `host/http/live-voice-conversation.ts` keeps its rules (one conversation, holding and resuming a lost one, idle and pairing checks, news, screen, end reasons) and loses the process, the JSON-RPC and the installation checks.
- **Failure stays contained.** Today a crash kills only the plugin's process. In the server an error nobody catches ends the whole gateway (`cli.ts`, `uncaughtException` and `unhandledRejection`). So every way into the session goes through one guard that ends that conversation with `failed`: socket events, timers, and every promise not awaited. Every wait, buffer and queue has a limit, the waiting news included. Tests throw and reject from each entry, stall the socket and send malformed messages, then check that the gateway still answers and a new conversation opens.
- The `live_voice` plugin capability goes, with its protocol, card facts, docs and tests. Two real users of it are leaving; keeping it for a third nobody has would keep both paths alive. Every other plugin capability stays.

**Settings.** One page, "Live voice", in Pendant and voice: provider, voice, language, speed, soft ticks, key. The gear in the bar opens it. The voice picker with its filters and samples moves over as it is. Each provider keeps its own chosen voice. With no key there is one row for each company, "Add your OpenAI key" and "Add your Google key", and no voice button anywhere, as today.

**Keys.** In a private file of their own (a `SECRETS` entry), read only by these adapters. Not in the sign-in keys: those are loaded into the server's whole environment at start. Moving Life to another computer (`move-handoff.ts`) carries them too. Typed on the page of any of the three apps, over the Mac link only (a plugin's secret could be typed only in a terminal), checked with its company, then kept; no app reads it back. The first key of a company picks its voice.

## Hanging up and calling back

- The model decides from meaning, in any language. No list of phrases in code. ChatGPT needs nothing new. For Gemini, the tool's description says that a spoken goodbye does not close anything by itself: only the call does.
- **Taking it back.** Today the conversation ends once the goodbye is sent, before it has been heard, and the phone closes the microphone. In the core, the session waits until the goodbye has played and 1.5 s more, microphone open. Speech starting in that time holds the end for up to 3 s (OpenAI says `speech_started`, Google `voiceActivity`: his words themselves come only once he stopped); if the transcript has words, the goodbye is cancelled, else it ends. The 3 s count from the end of the sound, and a sound that never stops holds it 15 s at most. A cough or an echo with no words changes nothing.
- A socket that closes while a goodbye is waiting ends as `goodbye`, never as a lost voice that starts again.
- A goodbye holds through a lost connection (#6799, the move keeps it).
- A short sound says it is closed, on all three apps, so he knows with the phone in his pocket. The host puts it last in the stream: the apps already play what is queued before they close, so none of them changes. After a goodbye only: his own tap on End needs none.
- A question still being answered goes on. Its answer lands in the Life chat and notifies like any other.
- The log says what ended a conversation: goodbye, End button, never ready, unpaired, quiet, replaced, off, failed; and marks a lost voice that is being started again as such. From the core on, also that the tool was called. Never words.
- After it ends the pendant is free at once, and "Hey Life, let's talk" starts the next one with the recent chat, as today.

**Measured again on the core**, with the same 60 phrases said twice on each provider, English and French, at rest, over the voice and with a question in flight, plus 10 changes of mind. Pass: at least 116 of 120 endings, no wrong hang-up, every change of mind kept, and ChatGPT no worse than today. The script goes to `scripts/evals/`.

## Starting from the pocket

The one part that is not certain, so it is tried alone and holds nothing else back.

- iPhone: Apple's PushToTalk framework lets an app start transmitting from the background after a Bluetooth accessory's characteristic changes, and has a full-duplex mode ([starting](https://developer.apple.com/documentation/pushtotalk/ptchannelmanager/requestbegintransmitting(channeluuid:)), [modes](https://developer.apple.com/documentation/pushtotalk/creating-a-push-to-talk-app)). The pendant is such an accessory. Cost: he turns it on once with the app open, and iOS shows its own talk control while it is on.
- Unknown until tried on his iPhone: whether a start some seconds after the wake is accepted, sound through AirPods, and that it leaves the pendant's recording and "Hey Life" alone.
- Android restricts this too, in its own way. Checked on a real phone in the same step.
- Not using the pendant's own microphone for the conversation: it has no echo cancellation against the voice and adds Bluetooth delay.
- If the trial fails, today's notification tap stays, and the plan says so.

## New once it is inside Life

| | What he gets | When |
| --- | --- | --- |
| 1 | Closing sound first; then a change of mind, and Gemini hanging up as well as ChatGPT | first, then with the move |
| 2 | Change provider in one tap, or by asking Life; no approval | with the move |
| 3 | What each conversation cost, in Life's spending, from the usage the provider reports | with the move |
| 4 | Lock Screen and Dynamic Island: talking, muted, End; the ongoing notification on Android | after the move |
| 5 | Start from the pocket | if the trial passes |

Not building: Life calling him first, a second provider taking over mid-conversation, a memory of the raw audio, local voice models, a phrase list, a separate goodbye detector.

## Parity list

Checked on the old and the new with the same script, before the plugins go:

- **Starting:** voice button, typed or dictated ask, "Hey Life", notification tap; once per ask; not on the Mac app for a pendant ask; greeting.
- **Talking:** cutting in, typing meanwhile, files sent as ordinary messages, mute, ticks, four speeds, languages, Google's session renewed without a gap.
- **Knowing:** last 6 exchanges, news from the chat, screen in front of him given to Life and never to the provider, name lookup, hidden people and chats left out.
- **The chat:** both readings of a question, "Answered by the voice", drafts held for his Send, answers that land after the end.
- **Microphones:** the pendant's words go to no other ask while the phone listens, and are the pendant's again after.
- **Voices:** every voice, filters, samples, each provider's own.
- **Look:** bar, words, glass, margins, gear, on iPhone, iPhone Duo, Mac and Android.
- **Connection:** "Connecting" until it can hear; a lost connection taken up again within 60 s with the same conversation, a new one after that, five minutes of trying at most; typed words never sent twice.
- **Life's side:** `start_live_voice` is offered only while a voice is ready, also after a key is added or removed under a running main session; `startsLiveVoice` on the answer; every new setting in `SETTING_DEFINITIONS`; an update waits for the conversation.
- **Ending:** button, 60 s without input, 5 min idle, replaced, unpaired, provider failure, each with today's message.
- **Speed:** time from tap to ready, and from the end of his words to the first sound, no slower than today's median over 10 starts per provider.

Result, 31 Dec 2026, on the merged code. Tests cover it, on the server (`live-voice-routes.test.ts`, `host/http/live-voice/*.test.ts`, `start-live-voice.test.ts`) and on both phones (`LiveVoiceSessionTests.swift`, `LiveVoiceSessionTest.kt`): Talking, Knowing, The chat, Voices, Connection, Ending, and the start by asking. Speed and hanging up were measured with both providers. The phones' microphone, sound and bar code did not change with the move.

Still to see on his own devices once the update is in: a start from "Hey Life" and from the notification, the pendant's words during and after a talk, and the page on his Mac and iPhone Duo.

## His data and what leaves

A category C step (`.claude/rules/memory.md`), approved by the owner on 31 Dec 2026 with a backup taken and checked first. `host/updates/convert-live-voice-plugins.ts`, run once at the update's write boundary, only on the app's own state (`isAppState`), never from a checkout.

1. **Read strictly.** The two plugins' folders, settings, secrets and `state.json` entries. A file that does not parse stops the step: nothing is changed or removed, and the log names the file.
2. **Back up** those files whole into a dated folder under `migrations-backup`, which exports leave out, written with `writePrivate` (Windows included). Read back and compared byte for byte. A difference stops the step. The folder holds keys, so the server removes it 30 days later.
3. **Write** his keys, and for each provider the voice, language, speed and ticks he chose. The provider that is on stays on. What the new place already holds wins.
4. **Check** by reading the new place back against the old. Only then remove the two plugins with their settings and secrets, and withdraw the approval card for Gemini Live.

- Stopped at any point, the next start finishes it. With no plugin installed, or a second time, it does nothing. A backup from before the move, restored later, goes through the same step.
- Nothing printed or logged holds a key: names and counts only.
- Another plugin that declares `live_voice` is left on disk, off, and said so once.
- Tests: each input state (none, one, both, waiting for approval, a corrupt file, a key in both places), stopped after each step, run twice, and Windows paths.
- Past conversations in the Life chat are not touched.
- Nothing new goes to Google or OpenAI. `SECURITY.md`'s two entries change from "installs the plugin" to "adds a key and starts a conversation". Off until he adds a key. The end of a conversation still ends the sending.

## Milestones

- [x] Hang-up measured on today's voices · V00 (31 Dec: ChatGPT passes, Gemini does not)
- [x] Closing sound, and end reasons in the log · V01 (#6811)
- [ ] Pocket start tried on a real iPhone and Android phone · V02
- [x] Core, two adapters, taking a goodbye back, settings, keys, costs, move of his choices · V03 (#6813)
- [x] Live voice settings page and gear on iPhone, Mac and Android · V04 (#6813)
- [x] Plugins and `live_voice` removed, docs and gates · V05 (#6815)
- [ ] Parity list seen on his own devices: the lines tests can't show · V05
- [ ] Lock Screen, Dynamic Island and Android notification · V06

V01 lands alone and works with the plugins he has. V02 runs beside it and needs him with his phone. V03 and V04 land as one PR, because the server and the apps change together; the parity list is run on it before it lands. V05 follows at once as its own PR, removals only. V06 comes last, designed first.

## Review

Strict: keys, what leaves the Mac, `host/http/**`, `prompts/**`, stored data. Independent plan review before V01 starts; independent PR review for V01, for V03 with V04, and for V05.

## The owner decides

1. Build this plan: "Live voice plan: Yes, build it" (31 Dec 2026).
2. Remove the `live_voice` plugin capability: "Voice plugins: Yes, remove them" (31 Dec 2026).
3. Open, only if the pocket trial passes: iOS's own talk control on his Lock Screen while pocket start is on. He decides on what he sees.
