# An address in a message is underlined and opens in his maps app [DONE]

Created: 2026-12-29
Work-Outcome: A street address someone writes in a chat is underlined on all three apps, and a tap offers the maps apps installed on that device.

## Goal

The owner asked (29 Dec 2026) that addresses in messages, in every language possible, are underlined and pressable as in other messaging apps, and that a tap asks
Apple Maps or Google Maps, depending on what the phone has installed.

## What was measured

On this Mac, read-only, counts and masked shapes only: 19,640 distinct messages holding a number, from five chat archives.

| Way | Finds |
|---|---|
| Apple's `NSDataDetector` | US and UK English, Japanese, Chinese, Korean, Thai script. Misses French, German, Spanish, Italian, Dutch, Portuguese, Russian, Arabic (made-up samples); 4 of 106 French-looking addresses and 17 of 112 Thai ones in English in the real chats |
| Google ML Kit | 15 languages, a model to download per language on each phone; no Mac Catalyst support found |
| libpostal | Parses an address already found; doesn't find one in a sentence. Its street word lists are noisy ("bad", "bach") |
| A short list of strong street words beside a house number | 194 messages; nearly all wrong ones are everyday words before a number ("place at 9", "cours de 9", "Villa ... 9") |

No golden standard exists for this in all languages at once. The last row is precise, needs no download, and gives the three apps one answer.

## The owner's steer (29 Dec 2026)

"With the iPhone built in detector, could we just have that in Life? Right now we're not using it for the messages. The main thread is fine, it should be
unhobbled, the intelligence should know how to make a link already. But for the messaging, and any other parts where relevant."

So the built-in detector comes first (A0), alone in its PR; the server's list (A1, A2) then adds only what it misses. Life's own answers are left alone.

A0: `NSDataDetector` already runs on chat text for web links alone (`ChatFormattedText.linkDetector`). It also takes addresses and phone numbers, on iPhone and Mac:
- in chat bubbles and drafts (`ChatFormattedText`, `DraftView`) and in words someone else wrote on cards (`ContextMarkdown`, checked per caller so Life's own answers don't change);
- Android's twin is its own on-device `TextClassifier` (addresses, phone numbers), tried on the same made-up samples first;
- text with no digit skips it; results stay in the existing cache; a page's drawing time is measured before and after.

As built: A0, A1 and A2 land in one PR, so the three apps get addresses together. `ContextMarkdown` (cards) is left alone. Android marks Life's
addresses and tells phone numbers by the same rule as the iPhone; it has no on-device detector of its own.

The languages Life hears on his computer (`LOCAL_SPEECH_LANGUAGES`: German, English, Spanish, French, Italian, Portuguese) must each have addresses in
`message-addresses.test.ts`, so a language added there without them doesn't compile (the owner, 29 Dec 2026: "it would make sense to be unified").

The review (29 Dec): a name stays on one line and ends at a full stop; a mention is never a link; on iPhone and Mac the slower detector runs only on words
with five digits (0.74 ms against 0.13 ms for links alone).

Measured on 20,018 real messages: 239 hold one. French-looking 98 of 108, Thai in English 92 of 116, German 13 of 13 (Apple's own: 4, 17 and 0).

## Fixes from the plan review (hold for A0 and A2)

1. Match on each drawn block's finished string, not per styled run: an address over two lines or half bold still matches; every occurrence is marked; links and code are skipped; one miss never drops the next.
2. Addresses are part of both render cache keys (A2).
3. Link colour plus one underline; web links in bubbles get the same underline on iPhone and Mac.
4. iPhone and Mac: the chooser is a helper in `Root/OutsideThread.swift` (`thread-covers.test.ts`), with the chat's own `openURL` handler. Android: a long press on a link still opens the bubble's menu and never opens the link too.
5. Report found out of total (French-looking 106, Thai in English 112), not only wrong hits. Add the "Sukhumvit Soi 11", "Moo 5", "99/1" shapes. Say which languages are covered.
Also: compute from the shown text after deletions; Unicode letter boundaries; time limit for a whole hostile page of 60 messages; line breaks become commas in the maps search; a made-up address in the shared fixture.

## Design

1. **One pure function on the server**, `addressesIn(text): string[]`, returns each address exactly as written.
   - Shapes: number + street word + name (French, Vietnamese); street word + name + number (Spanish, Italian, Portuguese, Polish, Romanian, Russian, Ukrainian,
     Arabic, Indonesian, Turkish); number + Name + street word (English); one word ending in a street word + number (German, Dutch, Nordic); Thai, Japanese, Chinese and Korean patterns.
   - Everyday words (place, cours, passage, route, villa, square, via, largo, corso, court, drive) count only when a house number comes first and a capitalized name follows, or when a postcode ends the address.
   - The end of the address takes in what follows on the same line or the next one when it is a postcode with a town, or a district and city after commas.
   - Links, mail addresses, phone numbers, times and prices are never part of one. Text over 4,000 characters, or with a line of 1,000, is not looked at.
   - Every pattern is linear in the text's length (bounded repeats), and is run on a long hostile text in its test.
2. **The wire**: a chat message gains `addresses: string[]`, absent when none, in `read_messaging_chat_page`. Computed at read; nothing is stored, nothing leaves the computer.
3. **The apps** underline each listed text where it stands, the way mentions are marked, in the bubble's link look. They detect nothing themselves.
   - iPhone and Mac: a tap opens the system's choice of `MapsApp.offered` (Apple Maps, Google Maps); with one installed it opens at once. Mac: Apple Maps, or Google Maps in the browser is not offered.
   - Android: the system's own chooser, `geo:0,0?q=`, as answers' places do.
   - A long press keeps the bubble's menu.
4. Address alone goes to the maps app he taps, by his tap, as any link does.

Out: addresses in Life's own answers (they have their place block), venue names without a street, notifications.

## Checks

- Server: a table of made-up addresses in each language, exact text returned; a table of near misses ("place at 9", "cours de 9h", "route 66 was fun", prices, times, phone numbers, order numbers) that return none; hostile long text in under 50 ms.
- On his chats, read-only, counts and masked shapes: found, and wrong among found, before landing.
- Kit and Android: the listed text is marked, twice in a message is marked twice, inside bold too, a text not found marks nothing.
- iPhone, Mac and Android pictures of a made-up chat, light and dark; the tap on a simulator with one and with two maps apps offered.
- A chat page of 50 messages: read time before and after.

## Milestones

- [x] Built-in detector in messages and other people's words on cards · A0
- [x] Server finds them, on the wire · A1
- [x] Underlined and tappable on iPhone, Mac, Android · A2
- [x] Landed and checked on his computer · A3

## Outcome

Landed in #6524. Checked live on the owner's computer (30 Dec 2026): Life returns the exact address in two real chats. The underline and the maps choice were seen on simulators, not on his phone.
