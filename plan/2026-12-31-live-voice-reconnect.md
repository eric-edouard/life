# A live voice conversation survives a lost connection [BUILDING]

Created: 2026-12-31
Updated: 2026-12-31
Branch: t3/live-voice-reconnect

## Goal

A live voice conversation goes on after the phone's connection to the computer is lost and comes back. The owner, 31 Dec 2026: dropped connections are not acceptable.

## What happens today

- The host ends a conversation after 10 s with no input post (`NO_INPUT_MS`), or as soon as its stream aborts.
- The phones end it when the stream ends or one input post fails twice. On iPhone and Mac a post may wait 15 s, longer than the host waits for the next one, so one stalled post already ends the conversation.
- Neither side can take a conversation up again. On 31 Dec a phone fell silent mid-conversation, the host ended it as `quiet` 10 s later, and about three minutes later the phone reported a failed dial, then a recovered one. Why it fell silent is not proven: its events say it could not reach the host afterwards, not what happened at that second.

## Approach

1. **One request takes a conversation up again.** The phones open `GET /live-voice/conversation?resume=<id>`, with no `resume` the first time.
   - Still held for the same paired client: the new stream replaces the old one and `ready` carries the same id. No greeting.
   - It ended on the computer while the phone was away (goodbye, five idle minutes, another device's start, plugin off): `ended` with that reason, so a microphone never opens again after a goodbye. The host keeps each client's last end in memory.
   - Ended by the 60 s limit, or unknown to a restarted host, and no conversation is open: the host opens a new one the ordinary way (it is told the latest exchanges) and `ready` carries a new id. No greeting.
   - Another paired client's conversation is open: `ended` with `replaced`. A resume never takes the voice from another device.
2. **The host holds a conversation for 60 s**, for every client. A lost stream or 10 s with no input detaches the stream and keeps the voice plugin. After 60 s with no input it ends as `quiet`.
   - Each stream is its own attachment. An abort or a cancel detaches only its own, so the old stream's late abort never touches the new one.
   - Detached, nothing is written to a stream: sound and lines are dropped and the unread limit does not apply. An ask goes on and its answer is still kept in the chat. Back on the same id, a finished answer that was dropped is not spoken again; the chat has it.
3. **The phones reconnect by themselves.** When the stream or an input post fails for want of a connection, the phone keeps the microphone, stops playback and its count, and opens the stream again after 1, 2, then every 4 s, until it is back, the owner ends it, or five minutes pass. Then it says the connection was lost, as today.
   - The bar says "Reconnecting" over any words, its level bars at rest, so an open microphone is always explained.
   - Input, mute heartbeats and screen posts pause until `ready`.
   - Kept sound is capped the whole time (newest 6 s on iPhone and Mac, 4 s on Android).
   - The host says it is alive every 5 s from the start, and the phones take 10 s of silence for a lost connection (20 s before: over a real link the bar stood still that long).
   - `ended` from the host never reconnects. Neither does a sign-out: `MCPError.notPaired` and `.unknownPhone` on iPhone and Mac, `LifeError.NotPaired` and `.UnknownPhone` on Android.
4. **The post on its way is kept until answered.** Same id: it goes again with its own number, which the host already ignores if it had it. New id: numbers start at 1, its sound is dropped, and typed words whose answer never came go back to the field rather than being sent twice. Typed words not yet posted are sent.
5. **End still ends at once.** End posts `/live-voice/end` as today. If that post is lost too, the 60 s limit ends the conversation.

The input post keeps its time limit: with a 60 s hold it no longer ends anything, and cutting it below the link's own 10 s dial would drop the shared connection.

Unchanged: who may open a conversation (paired owner app, Mac link only), one conversation at a time, sign-out and plugin off end it within a second even while detached, five idle minutes end it.

6. **The voice's own connection counts too.** When the voice stops by itself after at least 10 s of work (its provider's connection, the provider's 60-minute limit, a crash), the host closes the stream with no `ended` and forgets the end, so the phone comes back and gets a new voice that knows the latest exchanges. While the provider stays out of reach the phone keeps trying, up to its five minutes. A voice that stops within 10 s says why, as before, so a broken one never loops.
   - The five-minute idle limit carries over to the new voice, so nobody talking ends it however often the voice is lost. A real end stays recorded even if the voice stops while closing.
   - A phone told by an input post that its conversation is over (409) asks to take it up again instead of ending: the host answers `ended` with the reason, or starts another.
   - An ask on its way when the voice is lost goes on; its answer is in the chat, and the new voice does not speak it by itself.

## Not covered

An app the system stops cannot open the microphone again from the background: the owner reopens it.

## Checks

- Host: abort then `resume` gives the same id, the plugin is not restarted and input numbers go on. The first stream's abort after the second attached changes nothing. Sound and lines for longer than the unread limit while detached end nothing. Another client's `resume` with an old id gets `replaced` and the open conversation goes on. Past the limit it ends and frees the slot. Sign-out, plugin off and End while detached end it.
- Phones (iPhone and Mac share one session; Android its own): a stream lost mid-conversation reconnects with the microphone still open. Typed words on their way: once with the same id, back in the field with a new one. A new id restarts the numbers. Kept sound stays capped while reconnecting. No screen post meanwhile. End while reconnecting stops at once and never reopens. The time limit gives today's notice. `ended` and a sign-out never retry. A slow post that is answered never reconnects.
- Real link: cut it for 20 s and for 90 s during a conversation with made-up context. The first keeps its id, the second gets a new one, and both go on without a tap.

## Milestones

- [x] Plan review · V01 (second round passes at 8374e862)
- [x] Host holds and resumes · V02
- [x] iPhone and Mac reconnect · V03
- [x] Android reconnects · V04
- [x] Real link cut for 20 s and 90 s · V05 (the shared iPhone and Mac session over a real link; Android by its unit tests)
