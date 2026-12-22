# voice-server/

Reference: how Life talks to the voice server.

The voice server is a program of its own ([its page](../../../voice-server/src/README.md)). It keeps the sound and the
words. Life asks it for them here, through its API, never through its code. Two other files reach it:
`../host/http/voice-forward.ts` passes the phone's requests on, and `../host/processes/voice.ts` checks that it answers.

A file uses only the files above it.

| Part | What it does |
| --- | --- |
| `voice-server-call.ts` | The one way in: every call, and the closed lists of what Life may read and may change. |
| `voice-store-db.ts` | The database handle of Life's local index. Only this folder can run a query on it. |
| `voice-store.ts` | That index: which conversations there are, who spoke and when. Never the words. |
| `voice-server-transcript.ts` | The words of a recording. |
| `voice-server-search.ts` | Finds what was said. |
| `voice-server-corrections.ts` | "That was Ana": passes on the owner's correction. |
| `voice-server-places.ts` | Where the owner was. |
| `voice-server-status.ts` | Whether the pendant and the phone are there. |
| `voice-server-recorded.ts` | Which hours the pendant recorded. |
| `voice-server-spending.ts` | What it cost. |
| `voice-notes.ts` | Turns a voice note from a chat into words. |
| `voice-turns.ts` | Conversations and turns, read from the index. |
| `voice-server-feed.ts` | Keeps the index up to date from the voice server's list of changes. |
| `voice-server-speech.ts` | Whether someone has finished speaking. |
| `voice-server-conversations.ts` | Conversations by who spoke, or when. |
| `voice-server-speakers.ts` | Who the voices of a recording belong to. |
| `teach-owner-voice.ts` | Teaches Life the owner's voice during setup. |

## Where to start

- What Life may ask and change: `VOICE_SERVER_READS` and `VOICE_SERVER_WRITES` in `voice-server-call.ts`.
- How a new conversation arrives: `voice-server-feed.ts`.
- What the answers look like: `apps/voice-server/openapi.json`. `voice-server-contract.test.ts` checks that both sides agree.
