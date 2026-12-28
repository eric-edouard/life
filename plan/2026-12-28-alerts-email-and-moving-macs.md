# Alerts that arrive, email without Resend, and moves that tell the truth [IMPLEMENTING]

Created: 2026-12-28
Updated: 2026-12-28
Branch: t3/alerts-email-moving-macs (plan); one branch per PR below
PRs: #6266, #6268, #6260 merged; PR C open

Plan review: passed on 48029be0a (28 Dec 2026, third round). The owner picked on 28 Dec 2026: "Go with your picks".
The owner said yes on 28 Dec 2026 to the settings conversion and to both drawings (Computer alerts, and the move page).
Waiting on: nothing.

## Goal

1. When Life breaks, the owner finds out on a device they are looking at, with no account to set up.
2. Anyone who connected Google can get the nightly report by email in one tap. Nobody needs Resend, a domain or Terminal.
3. A permission that is on in System Settings works, or Life repairs it. It never sends someone to a switch already on.
4. After a move, Life lists what is really left to do on this computer, and each line ticks when it really works.

## What is true today (read on origin/main, 28 Dec 2026)

- Resend is the only way Life mails its reports (`byMail`, `host/outputs/report.ts`). Gmail already sends card drafts. It needs the user's own Resend account, a
  verified domain and a key put in the Keychain from Terminal (`docs/use/settings.md`).
- The phone's **Computer alerts** setting (`mail`) still lets anyone type a sender and a recipient. Without the key,
  every report and alert then fails with no notification: a log line, and a nightly delivery error in the job's state. This happened on the owner's Mac mini: 34 failures in a day.
- With `mail` unset, reports and alerts are a notification on the computer only (`onMac`), useless on a computer nobody
  is sitting at.
- Broken setup already works well: one phone notification, one line in the chat until fixed, a tap opens the fix
  (`look-for-broken-setup.ts`). Red source cards already show there too (`readBrokenSources`), but are never pushed. With no
  paired phone, or a refused push, nothing is said on the computer.
- Google sign-in already asks for `--gmail-scope=read-send`, and `gmailSend` sends drafts with it. Mailing a report
  needs no new permission from someone who signed in that way.
- The report's content is partly for developers (tokens, agent service health).

## Decisions

- **D1 · Alerts and the report are two things.** An alert means something needs the owner. The report is reading
  material. Today they share one pipe, so losing email loses both.
- **D2 · What lasts is broken setup; what happened once is told where it was asked.** Broken setup keeps its rule (10
  minutes for Life's own repair, cleared only by a clear "works"). It gains the persistent conditions below, each with
  its own timing. Every new problem goes to the phone; no paired phone or a refused push: a notification on the
  computer, once, recorded so the 5-minute look never repeats it, while the phone is still retried. No alert by email.
- **D3 · Email goes from the owner's own Google account to that same address.** The setting names an account; at each
  send the address is derived from that account, read fresh (never the 5-minute cache) as one Life still holds. A
  known missing send scope is refused. gog can't prove the send scope by a read, so until a report has gone the row never claims it
  works; a definite refusal asks to sign in again, an uncertain outcome is said as uncertain. The function takes a
  report and its key: no recipient, CC or sender input, and no agent, prompt or tool reaches it. It lives in its
  own file, `nightly-report-send.ts`, so the general send stays private to cards. Turning it on or changing the account needs the owner's own paired
  app, checked by the server; an agent's token, a generic settings write, a reset or an undo can only turn it off.
- **D4 · Resend leaves Life.** `byMail`, the key, the `{from, to}` setting, its docs and its report line in SECURITY.md are deleted.
  The relay's own Resend use stays. Life stops reading the owner's Keychain item and never deletes it.
- **D5 · Life recognises its report by its exact subject, between the owner's own addresses.** Both mail readers turn the
  owner's sender into "me" and mark a mail to oneself as words to Life, and a body can be missing or partial, so neither
  a sender rule nor a line in the body holds. The report's subject has one exact form, `Life · Nightly report · 28 Dec
  2026`. A mail from an own address, only to own addresses, whose whole subject has that form (Apple Mail's separate
  `Re:`/`Fwd:` prefix empty) is dropped **in the readers**, one message at a time, before anything is marked or grouped.
  It stays in the archive. No stored list, so it survives a restore, another account and an unknown send outcome. Any
  other note titled `Life · …`, a reply and a forward stay the owner's.
  Past Resend mail: the old sender is kept in its own field, used only to recognise it, exactly as today.
  `agentReportSenders` and what it means don't change.
- **D6 · One attempt per report.** The key is recorded before handing the mail to Gmail. An unknown outcome is never
  retried. The report is saved on the computer first, so it is readable whatever Gmail does.

## The owner's picks (28 Dec 2026: every one as recommended)

| Pick | Picked | Not picked |
| --- | --- | --- |
| **P1 · Is the email report on by itself once Google is connected?** | **No: one tap turns it on.** It puts private memory content in a mailbox every night, so nobody should discover it by surprise. | On by default, with "Turn off" in the mail |
| **P2 · Apple Mail for people without Google?** | **Not now.** It needs another macOS permission, opens Mail, works on Macs only, and Life can't tell whether the mail left. Phone alerts already cover these people. | Build it as a second sender later |
| **P3 · Without email, does the nightly report still notify?** | **No.** Silence means handled. The report stays readable on the computer. | Keep today's notification every night |

P1 is also the owner's yes to a new exception to "Life sends only a card's draft": the nightly report, from their own
Google account to that same address, once they turn it on. It covered one test mail
to the owner's own address too, sent on 28 Dec: another needs a new yes.

## What people see

Settings › Interruptions › **Computer alerts** (existing row, same name). The two address fields go.

- **Alerts** · "On your phone". Not a choice. No phone paired: "On your computer".
- **Nightly report** · Off, or "By email to ines@example.com".
  - Google connected: one tap. Several accounts: choose one, the first already picked.
  - Google not connected: "Connect Google to get it by email". It opens the existing sign-in and comes back turned on.
  - Google signed in without permission to send: the same button says "Allow sending" and signs in again.
- Turning it on sends nothing by itself: the row says "First one tomorrow morning", then "Last sent today, 05:32".

When something breaks, one notification and one line at the top of the chat, as today:

| What | Title | Line |
| --- | --- | --- |
| Email stopped | Your nightly report isn't arriving | Google needs you to sign in again. |
| Screen recording refused | Life can't see your screen | Open Life on your computer to fix it. |
| A background task keeps failing | Life keeps stopping on a task | Open Life on your computer. |
| A run is stuck, or the night failed every try | Life can't finish last night's work | Open Life on your computer. |
| A to-do or deletion failed | (told where it was asked, and on the computer, as today) | |

Words are a draft. The settings page and the move summary are drawn and picked by the owner before being built.

## The four points

### 1 · Development builds stop poisoning permissions
macOS ties a permission to the app's id and its signature. Development and release builds share `app.life.mac` with
different signatures, so one's permission blocks the other's.
- **Changed after review:** no separate development id. Alone it breaks the single-instance guard, the link scheme, the updater,
  the unlock helper, the login item and the Keychain. The repair in point 2 undoes the harm, whoever caused it.
- Correct `docs/releasing.md`: an Apple Development certificate does not keep a release's permissions.

### 2 · Life repairs a dead permission
- **Allow** and the reopen banner stay exactly as they are. Nothing is cleared on a first press.
- **Fix it** appears on one row, for that row's own permission, only after its own failed recheck:
  - Screen Recording (needs a reopen): the owner allowed it, Life reopened for **that row**, and macOS still refuses. The reopen
    records every row it is for, not the first one waiting, and each record is used once.
  - Accessibility, Calendar (no reopen): back from System Settings, a fresh read still refuses.
- Another Allow or another visit to System Settings withdraws **Fix it** until the recheck fails again, so a grant just made
  is never cleared.
- **Fix it** reads the permission again first, then clears Life's own entry for that one permission
  (`tccutil reset <service> <the running app's id>`) and asks again. The row says it will ask again.
- Services: Screen Recording, Accessibility and Calendar (setup never asks for Contacts), each proven on the Mac mini before it is listed. Full Disk Access has
  no prompt and stays out until its recovery is proven.
- Mac only. Windows has no equivalent.

### 3 · No silent failure
| Today's alert | Becomes |
| --- | --- |
| Red cards (`redReport`) | Broken setup, own debounce kept, now pushed. Causes are merged **before** both showing and telling: Google covers Gmail, voice covers the watcher's "not polling". Each red card names its cause or is its own; one Life has no words for yet falls back to general ones, so none is silent |
| Pre-night check of background tasks | The same card, confirmed at once, other cards' debounce untouched |
| Crash loop | Broken setup while it loops. One already over is not a problem: the computer notification stays |
| Stuck run (`lockReport`) | Broken setup while the run holds past 3 hours; only when the model is reachable, as today |
| Night failed every try (`failureReport`) | Broken setup until a night succeeds. Offline and paused nights stay quiet. P3 silences only the good digest |
| Failed to-do | An outcome: the tap itself fails with its reason; the computer notification stays |
| Deletion leftovers | An outcome. **Today both phones hide it** (`todoError` reads as a plain removal): PR E shows it where the deletion was asked. The computer notification stays |
| Report by email not sent (new) | Broken setup, cleared by the next good send or by turning email off |

### 4 · The move summary is read, not written in advance
`MoveStep.swift` and `setup-move.js` show fixed sentences. Replace them with one server read, used by both:
- **Moved:** what the restore really brought.
- **Left to do:** only what this person used: Google, AI, each messaging network, 1Password, plugin sign-ins, connected
  Lives, and each macOS permission. "Used" comes from the restored settings and records; what the backup can't show is
  carried as a plain yes in it, no secret. Each opens its fix and ticks from a live check.
- Each line is one of: restored, to do, failed, can't tell. "Can't tell" is said, never shown as done. A failed handoff, only
  logged today, is a failed line: the restore tells apart nothing carried, unreadable, failed, partly applied and applied,
  and keeps that in a receipt without secrets, which "Finish setup" reads after a restart. Mac permissions are read by the app itself, never by the server.
- Whatever is skipped stays in Settings as "Finish setup", so closing the window loses nothing.

## Proved on 28 Dec 2026 (one mail, the owner's account to itself, 57 kB)

- Sent by file, no command-line limit. Labels: Inbox, Unread, Sent. Whether the phone notified: only the owner knows, and
  nothing depends on it.
- Gmail replaces a Message-ID we set with its own: stamping our own id cannot recognise the mail.
- The archive held it within a few minutes, as the owner's own mail, with subject and text whole. So without D5 Life would
  read its own report as the owner's words.

## Checks that would expose a wrong result

- Email: an account Life no longer holds, one without permission to send, an agent's token, a reset, an undo and a stale phone's
  `{from, to}` write are each refused or leave it off. A forced night (`nightly --force`) sends at most one per key.
- Recognition, in both readers: the report with a whole, partial or missing body is dropped; a self-note titled `Life · `, a
  reply, a forward, the same subject sent to someone else and the owner's messages in a mixed thread stay; a past Resend report is still Life's; another agent's
  report with the same subject start is not. The same after a restore and an account change.
- Alerts: missing push token, voice server down, push rejected, no phone, computer notification failing, restart between raise
  and tell, recovery. Each says it once and clears.
  Google with Gmail, and voice with the watcher: one notification. An ended loop, or recovery between two looks: none.
- Permissions, on the Mac mini: grant to a development build, install the release, Allow, reopen, Fix it: it works. A
  permission turned on before the first press, before reopening, or after a reopen that failed, survives. Two waiting at once.
- Move: restore a made-up Life that used Google and one network. A handoff whose second part
  fails says so after a restart. Only those are listed, none ticks
  before it works, and an old backup says "can't tell".
- Strict boundary: `SECURITY.md`, `acts-and-sends.md` and the glossary change in the same PR as the send.

## Migration

One forward settings step (`.claude/rules/memory.md`, "Changing stored data?", category C: backup, atomic write, frozen
fixture). `mail.from` moves to a field used only to recognise past reports; `mail` goes; the new setting starts **off**, for everyone, the owner
included, since P1 says one tap turns it on. This differs from
what the owner saw on 28 Dec, so it needed their yes (given 28 Dec). Tested: old phone with new host, new phone with old host, an old backup. `scripts/e2e/nightly-qa.ts`
keeps its own mail outside the app. This also replaces the owner's failing setting on the Mac mini.

## Milestones

- [x] The owner's picks · M0
- [x] Independent plan review passes · M1
- [x] PR A: docs correction, dead permission repair · M2 (#6260)
- [x] PR B: lasting alerts join broken setup, computer fallback · M3 (#6266)
- [x] Settings page drawn and picked (Gmail experiment done) · M4
- [x] PR C: email from the owner's Google, Resend removed · M5 (#6288)
- [x] Move summary (drawn and picked), PR D on Mac and Windows · M6
- [x] PR E: both phones say when a deletion left to-dos behind · M7 (#6268)

A and B are independent and come first: they fix what is hurting now. C needs B, so nobody loses alerts when Resend goes.

## Left out on purpose

- A separate development app id (point 1), alerts by email, and a report sent the moment email is turned on.
- A Life-run mail service: the memory's content would pass through a server of ours.
- Any mail provider choice, SMTP or custom sender.
- The owner's Mac mini tools and keys: that is agent-config, not Life.
