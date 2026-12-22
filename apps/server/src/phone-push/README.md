# phone-push/

Reference: how Life reaches the owner's phone.

Life writes no notification to Apple itself. It hands each one to the voice server, which knows the phone.

| Part | What it does |
| --- | --- |
| `hey-life-state.ts` | What the "Hey Life" activity on the Lock Screen says, cut to fit. |
| `voice-server-push.ts` | Sends: a notification, that activity's next step, or the removal of old ones. Remembers when the phone can't be reached. |

This folder decides nothing. When to interrupt the owner is decided in `../memory/owner-requests/gate-verdict.ts`, before
anything gets here.

## Where to start

- Send a notification: `notifyPhone` in `voice-server-push.ts`. It never fails loudly: it logs, and says whether Apple
  took it. That is not proof the owner saw it.
