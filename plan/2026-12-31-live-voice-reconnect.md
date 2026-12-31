# A live voice conversation survives a lost connection [DRAFTING]

Created: 2026-12-31
Updated: 2026-12-31
Branch: t3/live-voice-reconnect

## Goal

A live voice conversation goes on after the phone's connection to the computer is lost and comes back. The owner, 31 Dec 2026: dropped connections are not acceptable.

## What happens today

- The host ends a conversation after 10 s with no input post (`NO_INPUT_MS`), or as soon as its stream aborts.
- The phones end it when the stream ends or one input post fails twice. A post may wait 15 s, longer than the host waits for the next one, so one stalled post already ends the conversation.
- Neither side can take a conversation up again. On 31 Dec a phone fell silent mid-conversation, the host ended it as `quiet` 10 s later, and about three minutes later the phone reported a failed dial, then a recovered one. Why it fell silent is not proven: its events say it could not reach the host afterwards, not what happened at that second.

## Approach

1. **One request takes a conversation up again.** The phones open `GET /live-voice/conversation?resume=<id>`, with an empty `resume` the first time. If that conversation is still held for the same paired client, the new stream replaces the old one and `ready` carries the same id. Otherwise the host opens a new conversation the ordinary way (it is told the latest exchanges already) and `ready` carries a new id. `resume` skips the greeting.
2. **The host holds it for 60 s.** For a conversation opened with `resume`, a lost stream or 10 s with no input detaches the stream and keeps the voice plugin. After 60 s with no input it ends as `quiet`. Sound made while detached is dropped; an ask goes on and its answer is still kept in the chat. Without `resume` (an app not updated yet) nothing changes.
3. **The phones reconnect by themselves.** When the stream or an input post fails, the phone keeps the microphone, stops playback, says "Reconnecting…" in the bar and opens the stream again, waiting 1, 2, then 4 s between tries, until it is back, the owner ends it, or five minutes pass. Then it says the connection was lost, as today. The same id keeps the input numbers; a new id starts them at 1. Sound waiting to be sent keeps its present cap (newest 6 s on iPhone and Mac, 4 s on Android). Unsent typed words are kept. An input post waits 5 s, not 15.
4. **End still ends at once.** His End posts `/live-voice/end` as today. If that post is lost too, the 60 s limit ends the conversation.

Unchanged: who may open a conversation (paired owner app, Mac link only), one conversation at a time, sign-out and plugin off end it within a second even while detached, five idle minutes end it.

## Not covered

An app the system stops cannot open the microphone again from the background: the owner reopens it.

## Checks

- Host: abort then `resume` gives the same id and the plugin is not restarted; input numbers go on. Another paired client's `resume` never attaches. Detached past the limit ends and frees the slot. Sign-out and plugin off end a detached conversation. Without `resume` an abort still ends at once. End while detached ends.
- Phones (iPhone and Mac share one session; Android its own): a stream lost mid-conversation reconnects with the microphone still open; a new id restarts the numbers; End while reconnecting stops at once and never reopens; the time limit gives today's notice; `ended` from the host never reconnects; a sign-out never retries.
- Real link: cut the Mac link for 20 s and for 90 s during a conversation with made-up context. The first keeps its id, the second gets a new one, and both go on without a tap.

## Milestones

- [ ] Plan review · V01
- [ ] Host holds and resumes · V02
- [ ] iPhone and Mac reconnect · V03
- [ ] Android reconnects · V04
- [ ] Real link cut for 20 s and 90 s · V05
