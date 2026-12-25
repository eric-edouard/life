# models/

Reference: how Life asks an AI model a question.

A model gets words and gives words back. It has no tools here and does nothing by itself.

| Part                  | What it does                                                                 |
| --------------------- | ---------------------------------------------------------------------------- |
| `contract/`           | What every call shares (`contract/model-call.ts`): what goes in, what comes back, what it cost. |
| `prompt-parts.ts`     | Puts a prompt together from its written parts.                               |
| `providers/`          | One file or folder per provider. Nothing outside this folder reaches in.       |
| `runtime-auth.ts`     | What the rest of Life may know of the providers: who is signed in, to what.  |
| `mock-url.ts`         | Loopback mock LLM resolver and client (`LIFE_LLM_MOCK_URL`), measured copies only. |
| `llm.ts`              | The front door: every step of the memory asks through it.                    |
| `voice-model-call.ts` | The voice server's own door, the one file here it may use.           |
| `describer.ts`        | The one model that runs on the computer itself: it says what a photo shows.  |

`providers/claude.ts` and `providers/codex/` run the owner's Claude or ChatGPT subscription through its own program.
`providers/api-engines.ts` and `providers/api-routes.ts` call OpenRouter and allmodels with a key.

## Where to start

- How a question is asked, and which model answers it: `llm.ts`.
- What each prompt says, and when it runs: [the prompts](../../../../docs/prompts.md).
- Anything about Codex, from finding it to checking its signature: `providers/codex/codex.ts`.
