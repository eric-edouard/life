# Life's window: four follow-ups to the panel settings [DONE]

Created: 2026-12-23
Branch: t3/overview-followups

Follows [`2026-12-23-overview-controls.md`](2026-12-23-overview-controls.md), landed as `b9bb06dec1`.

## Goal

The panels read well with the owner's real data, not only with the made-up one.

## Changes

1. **Phone: one Disconnect per app name.** Seen live: 26 rows, 18 of them old pairings under one name, because each sign-in registers a new client. `appControlsOf` groups `readConnectedApps()` (phones and agents already left out, per client) by name. One control `app:<name>`, its latest use, and how many connections when more than one. Its one choice asks first, names the count and the latest use, and calls `revokePairedApp` once for each client connected under that name **at the press** (read again then, never from the window's list). A press for a name with none left is refused. No client of another name, no phone and no agent can be reached. Grouping is for display and this press only; nothing stored changes, nothing is revoked without the tap.
2. **A broken thing's fix sits above its settings.** A panel's main button (not a quiet one) is drawn before the controls, on Mac and Windows. Quiet buttons stay below.
3. **The Phone panel says its apps once.** The "Connected apps" fact goes; the rows under it are the list.
4. **A slow sign-in check doesn't remove an AI.** `readReadyEngines` keeps an engine whose check couldn't tell, instead of dropping it from the Memory AI menu.

Not here: ending old pairings automatically when an app signs in again (a change to sign-in itself).

## Checks

- A test per input of the press: one client, several under one name, a name shared with a phone and with an agent (those survive), a name gone, no confirm.
- Fixtures gain two clients under one name; both apps' parity tests read them.
- Hosted Mac tests and pictures; hosted Linux; independent review; land.

## Where it ended

Landed as #5226 (`3192766bb7`). Hosted Mac tests and pictures passed. Ending old pairings when an app signs in again stays unbuilt.
