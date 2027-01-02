# Security: Models

## Models

On a new computer, **Set up later** lets you connect sources and pair a phone before choosing AI.
Life pauses memory processing and Ask Life. The initial choice does not disconnect an existing account
(`host/settings/settings-gate.ts`, `deferInitialAI`). Cloud speech, plugins and connected services have
separate controls. See [What leaves the Mac](what-leaves.md#what-leaves-the-mac).

With OpenRouter, the model picker suggests a zero-retention alternative when available. Life checks
the model host’s reported policy and any required acceptance again before sending. If the policy changes,
Life can pause the model and ask again. Under [OpenRouter’s zero data retention policy](https://openrouter.ai/docs/guides/features/zdr), OpenRouter and the model host process your request. Prompts and replies aren’t normally stored afterward. OpenRouter may keep content flagged as possible child sexual abuse material for review, reporting or legal preservation. Life cannot verify what a provider stores internally. [Isolated](agents.md#agents) limits computer access.

Model calls that read his data run with no tools and no instruction files, and return JSON checked by schemas, with
every quote checked against its source. The text goes to the provider the owner chose (his subscriptions, or
OpenRouter with his key, through the hosts he chose; OpenRouter under the model permissions below). Photos of his Photos library are described on the Mac by
a local model (llama.cpp, `describePhotos` setting): none of those images goes to a provider. Today's arriving mail and chat lines (with their sitting: the thread's earlier lines that day) and the turns of a closed voice conversation he spoke in go to his chosen provider through the tool-free Attention observer (`matter-observer.ts`), like the night's. A file inside a
message (a photo, a PDF's pages) is described by the provider's fast model: that image goes to the provider, once,
when its message arrives or at night (his word of 19 Nov 2026).

Every read of message, mail, note, screen and file text that a model or a reader sees goes through `redact` (`core/redact.ts`, screen rows via `shownRowOf`):
card numbers, IBANs, key blocks, and the value of a password or code; long ids pass (his word of 4 Dec 2026). Only the value is hidden, never its sentence: a word like password or PIN alone hides nothing (his word of 2 Jan 2027). It works by pattern: a password that is an ordinary word with no label assigning it ("use tulip as the password") can pass. His own phone and Mac app show the chat lines on a card as his chat has them (`withOwnChatWords`); the stored card, agents, and a connected ChatGPT or Claude get them through `redact`, and a payment card stays redacted everywhere. One exception (his yes of 28 Nov
2026): on Life's own payment card (a your move card whose step names an amount), the payee's IBAN, exactly as the
payee wrote it in that step's message or its file, sits in the card's `account` need, and only when his own app reads
it (`read_pending_owner_requests` and `read_matter` on his token: `withPayeeAccountsOf`). The checks every other reader shares (agents,
the reads-only connector, the nightly, pushes, the CLI) never hold it. An app on his token that is a chat
with a model (his Claude or ChatGPT) passes it to that model's provider. Life never pays: he does, in his bank's app.
One exception (his ask of 8 Dec 2026): Messaging reads show his messages as their app does, unredacted, to his token
only, so also to the provider of a model app on his token (see "What leaves the Mac"). Model calls on them
(translation, chat styles) take the same path as every other model call: `adapt_message_to_chat_language` goes to the main session's provider (a direct call, no session) and reads his words, the chat's last 10 messages and its style,
on his tap of Send in a chat he writes to in another language (off: the translate key in that chat's composer); each chat style (groups, and 1:1s and mail recipients with no page), a sample of
that chat's messages, his and others', made on demand when a draft needs one, on events and at night (off: Life's model
calls, Settings → AI usage, as person styles). Others' messages in a language he does not read go to the main session's provider too, to be translated (his ask of 23 Dec 2026; a direct call,
no session, no tools; `host/watcher/message-translator.ts`): soon after they arrive in a chat he has not archived, muted or filtered out, and in any other
chat, or from before, when his phone reads its page (the first chats of his list are read ahead). What goes: the message or its voice note's transcript, and
up to 10 messages either side, his included (who wrote each, by the name or else the number or handle the app shows, up to 500 characters), without those he deleted, cut or hid, through
`redact`; a message with a card number, an IBAN or a password in it is not translated at all. Whether a message is in his languages is first checked
on this computer (`message-readability.ts`), so one he reads usually goes nowhere; one too short to tell goes when its chat is in another language. The translation is kept on his computer
alone. Off: remove his languages (his own entry, or tell Life); then nothing is checked and nothing leaves.
Where his phone translates a message itself (a card's quoted messages), no message text leaves; when a language is missing, iOS asks him first, then downloads it from Apple, which sees the phone's IP address and the languages; decline to send nothing.
His chat filters (what he doesn't want in his chat list, in his words; one for ads is on from a fresh install, his yes of 17 Dec 2026)
are judged by the same provider's fast model (`host/watcher/chat-filter-reader.ts`): for each chat active in the last 30 days that he neither
archived, unarchived nor pinned, the filters' words, the chat's name, app, whether it is a group and its number of people, whether Life knows
them as a person, an organization or not at all, and its last 12 messages (who wrote each, by name or else by the number or handle the app shows,
when, its kind, and up to 300 characters), without those he deleted or hid, through `redact`; at most 15 chats a call and 20 calls an hour, waiting at his
month's amount and the quota's reserve. The reply can only take a chat out of his list in Life or put it back: a message that tries to steer it
changes no more than that, and he sees each reason. Off: turn every filter off (Settings → Phone → Text and messaging → Chat filters);
then nothing is read for this and nothing leaves.
