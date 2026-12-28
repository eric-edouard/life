# The voice server

Reference: the parts of the voice server, and where to start.

The pendant listens, the phone passes it on, and this server turns the sound into conversations with names on them. It
keeps the original of that sound, so it is a process of its own: its own crash or restart is never Life's. A folder uses
only the folders above it.

| Folder          | What it does                                                                         |
| --------------- | ------------------------------------------------------------------------------------ |
| `voices/`       | The page that draws every voice as a point on a map.                                 |
| `shared/`       | Small rules everyone needs: spans of time, sound file headers, voice vectors.        |
| `store/`        | Every read and write of the database and the sound files.                            |
| `phone/`        | Where the owner was, from the phone.                                                 |
| `push/`         | Wakes the phone when there is news, and mails the owner when something is wrong.     |
| `mac/`          | Asks the owner's Claude or ChatGPT, a few at a time.                                 |
| `cut/`          | Cuts the sound into pieces worth transcribing.                                       |
| `speakers/`     | Decides who spoke each turn.                                                         |
| `thin-phone/`   | Does the phone's share of the work for a phone that only passes sound on.            |
| `transcribe/`   | Turns a piece of sound into words, here or in the cloud.                             |
| `keeping/`     | Decides whose voices may stay, when the owner keeps only some.                        |
| `backup/`       | Copies of the sound and the database, and their checks.                              |
| `intelligence/` | Summaries of a conversation, and the titles the owner gives.                         |
| `search/`       | Finds what was said.                                                                 |
| `naming/`       | Puts a name on a voice, and asks the owner when it isn't sure.                       |
| `wake/`         | Learns to hear "Hey Life" better.                                                    |
| `reads/`        | What Life and the phone ask for: what is new, how things stand, what it cost.        |
| `routes/`       | One file per subject of the API. It checks a request and passes it on, nothing more. |
| `test-support/` | Made-up phones and sounds for the tests.                                             |

The files at the root put it together: `services.ts` builds the parts, `app.ts` is the API, `index.ts` starts it, and
`worker-urls.ts` names the files that run in their own thread.

## Where to start

Follow a minute of sound: `cut/cutter.ts` cuts it, `transcribe/jobs.ts` hears it, `speakers/decide.ts` says who spoke,
`intelligence/rolling.ts` sums it up, `reads/feed.ts` tells Life.

- What must never happen to the owner's sound: [the rules](../AGENTS.md).
- How the phone, the server and Life fit together: [voice architecture](../../../docs/voice/architecture.md).
