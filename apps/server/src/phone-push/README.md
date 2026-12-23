# phone-push/

Reference: how Life reaches the owner's phone.

Life writes no notification to Apple itself. It hands each one to the voice server, which knows the phone.

| Part | What it does |
| --- | --- |
| `voice-server-push.ts` | Sends: a notification, the Live Activity's next state, or the removal of old ones. Remembers when the phone can't be reached. |

This folder decides nothing: whoever calls it has already decided to interrupt the owner. For an agent's card, that is
`../memory/owner-requests/gate-verdict.ts`. Every other caller, like an exact alert or an update, decides for itself; one
the owner did not ask for stays quiet under Only what I ask (`isOnlyWhatHeAsks`).
What the Live Activity says is composed in `../agent-service/main-session/live-activities.ts`.

## Where to start

- Send a notification: `notifyPhone` in `voice-server-push.ts`. It never fails loudly: it logs, and says whether Apple
  took it. That is not proof the owner saw it.
