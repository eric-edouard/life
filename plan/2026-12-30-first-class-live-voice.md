# Live voice is part of Life [DRAFTING]

Created: 2026-12-30
Updated: 2026-12-31
Branch: `t3/first-class-live-voice` (plan)
Status: waiting for the owner's yes, then an independent plan review, then the build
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

- **Hanging up by voice was built and has never happened in real use.** `live-voice.v3` tells the voice to call `end_conversation` when he is done. The host log holds 13 conversations that ran on 29 and 30 Dec: 13 ended with reason `owner` (the End button, or the phone closing it), 0 with `goodbye`. The log cannot say whether he asked and was ignored, because neither the tool call nor unfinished words are kept.
- **A goodbye cannot be taken back.** Once `end_conversation` is called nothing clears it (`pendingGoodbye`, both plugins): "oh wait, one more thing" is cut off.
- **He cannot hear that it hung up.** The end has no sound of its own.
- **Live opens only on a phone whose app is in front** (`RootView.startLiveVoice(askedIn:)`, `App.kt`). Otherwise the answer's notification starts it on a tap. iOS refuses to open a microphone from the background.
- Each provider is a separate program of 1,200 to 1,300 lines with its own copy of the turns, ticks, questions to Life and goodbye. A fix is made twice.
- Changing provider means turning one plugin off, the other on, and an approval.
- What a conversation costs is recorded nowhere: neither plugin reads the usage its provider reports.
- With the phone locked, nothing on the Lock Screen shows or ends the conversation.

## Landing beside this plan

Checked 31 Dec 2026. The build starts from main with these in it, and the move keeps what they do.

- #6798, merged: the bar says "Connecting" until the voice can hear, on three apps.
- `t3/live-voice-reconnect`, in review (`plan/2026-12-31-live-voice-reconnect.md`): the host holds a lost conversation for 60 s, the phones show "Reconnecting" and take it up again with `GET /live-voice/conversation?resume=`. It changes the host manager, its routes and both phone sessions, so V01 and V03 start after it lands.
- #6797, waiting for the owner's yes: prompt `live-voice.v4` (answers at once from what Life already said, goes on after an "OK"). The hang-up prompt is the next version after whichever is on main.

## Shape

One conversation core and two thin adapters, inside the server. The phones keep the same routes and the same stream.

```
phone or Mac app  ⇄  host/http/live-voice-*   ⇄  models/live-voice/session   ⇄  openai.ts | gemini.ts
(unchanged)          who, when, news, screen     turns, ticks, asks, goodbye     socket and message format only
```

- `models/live-voice/contract.ts`: what an adapter does (open, hear, read, give context, answer a tool, cut, close, list voices, sample) and what it reports. `session.ts` holds everything the two plugins repeat. The host passes in Ask Life and the name lookup as functions, so `models/` never imports `host/`.
- The manager in `host/http/live-voice-conversation.ts` keeps its rules (one conversation, holding and resuming a lost one, idle and pairing checks, news, screen, end reasons) and loses the process, the JSON-RPC and the installation checks.
- **Failure stays contained.** Today a crash kills only the plugin's process. In the server, every adapter callback runs inside the session's own catch and ends that conversation with `failed`; every wait and buffer has a limit. Tests throw from each callback, stall the socket and send malformed messages, then check that the gateway still answers and a new conversation opens.
- The `live_voice` plugin capability goes, with its protocol, card facts, docs and tests. Two real users of it are leaving; keeping it for a third nobody has would keep both paths alive. Every other plugin capability stays.

**Settings.** One page, "Live voice", in Pendant and voice: provider, voice, language, speed, soft ticks, key. The gear in the bar opens it. The voice picker with its filters and samples moves over as it is. Each provider keeps its own chosen voice. With no key there is one row, "Add a key", and no voice button anywhere, as today.

**Keys.** In `SECRETS.signInKeys`, beside OpenRouter's, read by name by these adapters alone and never put in an agent's environment. Typed on the Mac, or on his phone over the Mac link as a plugin's secret is today.

## Hanging up and calling back

- The model decides from meaning, in any language. No list of phrases in code. The next `live-voice` prompt version and the tool's description say what the tool is for, that a clear wish to stop needs no question back, one or two words of goodbye, and that talk about ending something else is not that wish.
- If he speaks again before it has closed, the goodbye is cancelled and the conversation goes on.
- A goodbye holds through a lost connection: a phone that reconnects after it is told the conversation ended, and never gets a new one with its microphone open.
- A short sound says it is closed, on all three apps, so he knows with the phone in his pocket.
- A question still being answered goes on. Its answer lands in the Life chat and notifies like any other.
- The log keeps that the tool was called and what ended the conversation: `goodbye`, `end-button`, `phone-closed`, `quiet`. Never words.
- After it ends the pendant is free at once, and "Hey Life, let's talk" starts the next one. The new conversation carries the recent chat, as today.

**Measured before and after**, with spoken, made-up audio against both real providers: 12 ways to end (English and French, blunt and polite, over the voice, with a question in flight), 12 that must not end ("I hung up on him", "tell her goodbye from me", "all right", an "OK" in the middle of an answer, a long pause), 5 runs each. Pass: at least 58 of 60 endings, 0 wrong hang-ups. The present prompt runs first, for the baseline.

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
| 1 | Hang up by voice, change of mind, closing sound | first |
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
- **Ending:** button, 60 s without input, 5 min idle, replaced, unpaired, provider failure, each with today's message.
- **Speed:** time from tap to ready, and from the end of his words to the first sound, no slower than today's median over 10 starts per provider.

## His data and what leaves

- Moved once, by the server, after a backup: his keys, and for each provider the voice, language, speed and ticks he chose. The provider that is on stays on. The two installed plugin copies, their saved settings and the open approval for Gemini Live are then removed. A second run changes nothing; a failed one leaves the plugins' files untouched.
- Past conversations in the Life chat are not touched.
- Nothing new goes to Google or OpenAI. `SECURITY.md`'s two entries change from "installs the plugin" to "adds a key and starts a conversation". Off until he adds a key. The end of a conversation still ends the sending.

## Milestones

- [ ] Hang-up measured on today's voices, then the new prompt, cancel and closing sound · V01
- [ ] Pocket start tried on a real iPhone and Android phone · V02
- [ ] Core, two adapters, settings, keys, costs, move of his choices · V03
- [ ] Live voice settings page and gear on iPhone, Mac and Android · V04
- [ ] Parity list run, plugins and `live_voice` removed, docs and gates · V05
- [ ] Lock Screen, Dynamic Island and Android notification · V06

V01 lands alone, on the plugins: hang-up reaches him before the move, and its test set then guards the move. V02 runs beside it. V03 to V05 land as one PR, because the server and the apps change together. V06 follows, designed first.

## Review

Strict: keys, what leaves the Mac, `host/http/**`, `prompts/**`, stored data. Independent plan review before V01 starts; independent PR review for V01 and for V03 to V05.

## The owner decides

1. Build this plan, including the next `live-voice` prompt version and the one-time move of his keys and choices. Recommended: yes.
2. Remove the `live_voice` plugin capability, so nobody can add another voice as a plugin. Recommended: yes.
3. Accept iOS's own talk control on his Lock Screen while pocket start is on, if the trial passes. Recommended: try it, then he decides on what he sees.
