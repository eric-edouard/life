# Agents see what works right now [DONE]

Created: 2027-01-01
Updated: 2027-01-02
Branch: t3/agents-see-what-works-now

## Objective

An agent with full access knows, before it picks a route or promises anything, whether the screen is locked and which
connections are not working. It then does everything itself but the step that needs the owner.

The owner approved all three parts below on 1 Jan 2027 ("Yes, build all three"), the brief's wording included.

## What went wrong (read on main e63c209847)

- `instructionsOf` tells a full turn one fact about the computer: "macOS" or "Windows".
- Four of the owner's asks between 27 and 31 Dec 2026 met a locked screen and learned it late, or only as "timeout" and "no windows".
  `readIsLocked` knows; only `read_settings` carries it to an agent.
- `read_integrations` says what each connection lacks and why. It is on the connector alone, never on agents' `/reads`.
- The brief says to offer a booking "without waiting to verify login", and nothing on naming a blocker already known. A worker promised
  to file a form, met the lock, and handed over the whole job after 100 seconds.

## 1. What works now, on every full turn · N01

- New `agent-service/computer-now.ts`, in the top layer and handed down as `AgentService.computerNow` (as `ownerSituation` is): `main-session/`
  and `wakes/` may not import it. None given (a test): no block. `readComputerNow()` returns one data block, `computer_now`, as JSON:
  `{ screen: "locked" | "unlocked" | "unknown", unlock?, connectionsNotWorking, connectionsCheckedAt? }`.
- `screen`: `hostPlatform.readIsLocked()` at dispatch, 1 s at most, then `unknown`. Null is `unknown`, never `unlocked`.
- `unlock`, only when not unlocked: `ask_owner_to_unlock_host` where the host `unlocksFromPhone`, else "only at the computer".
- `connections`: from `integrationsNow()`, those `broken` or `waiting_on_user`, each `name`, `state`, `why`, and `fixAt` where his app reconnects it. Never read while a turn waits:
  a cached background read (5 min), warmed by the turns themselves. Until one has settled, or when it fails, `"not checked yet"`, never an empty list.
  A failed read is tried again after 10 s, not 5 min.
- It goes in the turn's message as data, just before the ask or after the worker's packet or wake. Not in its instructions: those would change each turn.
- Who: the main session and workers, power `full`, the owner's own Life. Not: a reads turn, reminders, peers, host update, plugin chat,
  Isolated, a second Life, and a steer (the turn has it already).
- A failure of any part never holds or fails a turn.
- `host-access.v2` says how to read it: what isn't named wasn't checked; while locked, no window can be seen or clicked and a timeout there
  usually means the lock; the terminal, files and `life browser` still work; ask for the unlock only when the work needs the screen;
  a connection the owner's app reconnects carries
  that page (`fixAt`); another may have a computer step (`open_mac_setup_step`).

## 2. The setup list · N02

- `read_integrations` joins `/reads` for the main session and for a worker on a full turn. `readsServerOf` excludes it for every other role
  (`reader`, `reminders`, `peers`, `host_update`); `plugin_chat` and Isolated keep `CHAT_LOOKUPS`, which doesn't name it.
  `reader` has no exclusion today, so it gets its own. On the connector it stays the owner's token only (`isHisOnly`).
- A read: no new write, permission, recipient or stored data. It names connections, accounts' state and counts, never a key or token.

## 3. One line in the worker brief · N03

`agent-service-brief.v32` replaces the bookings paragraph with:

> When something outward still needs {{owner}}'s yes (a filing, a form, a booking, a purchase), offer to do it on {{owner}}'s yes
> (`outgoing: true`, e.g. "Book it for me"). A login or saved card you haven't verified doesn't hold the offer back; a blocker you
> already know goes on that card: name each step that will need {{owner}}'s hands and any route you found broken. Once {{owner}} approves,
> do it all yourself, signing in through a logged-in browser or an interactive `signin` card. For an unlock, sign-in, CAPTCHA or payment check, ask for that step alone, then carry on. Hand over the rest only
> when every sensible route has failed, and say what you tried.

The lines on the owner's yes, sends, declined sign-ins and payments stay as they are.

## Kept on purpose

The owner's Send, read-only turns for strangers' work, Face ID to unlock. No agent gets the computer's password.

## Checks

- `computer-now.test.ts`: locked, unlocked, null, a read that hangs, one that throws; both platforms' `unlock`; connections not settled, failed, all
  working, one broken; nothing but those fields leaves the list.
- Who gets it, by role and power: main, full worker (first turn and resumed), reads worker, reminder, Isolated, second Life, steer.
- `/reads` tool lists for each role above: `read_integrations` on two, absent on the rest. The live answer, nearly
  everything connected, is 14,000 characters of the 30,000 budget.
- Prompt cases, live: lock named and asked for alone; a locked screen with work that doesn't need it (no unlock ask); "not checked" is not "works";
  a form with a known blocker; the existing booking, decline and CAPTCHA cases unchanged.
- Replays with a real model on a made-up Life: a form that needs the screen, and the ticket ask, each locked and unlocked. Nothing is submitted. The lock state is
  forced in the made-up Life; the computer's own screen is never touched.
- Each new test fails without its change.

## Rejected

- Telling agents to try harder: the prompt already says "go all in".
- A health score or a list of routes to follow: the agent chooses; it lacked facts.
- Probing Chrome's extension or every command-line sign-in each turn: slow, and the agent can check one when it needs it.
- Agents holding the password to unlock: it also approves administrator commands.

## Plan review

1 Jan 2027, independent, at 5d665d4027: reshape on one blocker, `computer-now.ts` imported upward by both callers. Resolved with the reviewer's own
fix, above; its build hazards (`reader`, steers, failed reads cached 5 min, a late lock read) are folded in. Nothing else was contested.

## Results, 1 Jan 2027

- Live prompt cases, all passed: host-access 16, agent-service-brief 45, approvals-preference 10, worker-brief 3 (claude/haiku).
- Live on the host: 32 ms a turn, the lock read right, connections settled by the second read.
- Replays in the made-up Life (Sonnet 5.6): see the pull request.
- Landed 1 Jan as #6896 (bfce9dcfd2). Installed 2 Jan with 1.11.1: real full turns carried the note, with the screen both locked and unlocked.
