# Siri off for new installs

[IMPLEMENTING]

## Goal

The owner approved on 2 Jan 2027: new users start with **Siri** off. Existing installs keep what they have.

## Today

`phone.siri` is optional and absent means on (`main-session-requests.ts` refuses only `false`; `setting-rows.json` defaults to `true`). Most files hold nothing, so an existing install and a new one look the same.

## Change

1. Absent means off. `setting-rows.json` defaults to `false` and the host lets Siri through only when `phone.siri === true`.
2. `convertSettings`: an existing file with no `phone.siri` gets `true`. An explicit `false` stays.
3. `setSettings`: only when `settings.json` doesn't exist yet, it writes `phone.siri: false`, so the step never turns Siri on for a new install.
4. `settingsWithOf`: a reset of `phone.siri` stores `false` instead of removing the key, for the same reason.
5. `SharedWithPage.swift`: shows Siri as receiving data only when the setting is known to be on.
6. A backup from before the change restores with Siri on, as it was when saved.
7. Update the setting's words, `docs/SECURITY.md` and the docs site pages. Synthetic new-install seeds that write the file directly include `phone.siri: false`.

The independent review of 2 Jan 2027 rejected a separate stamp: the settings schema is strict, so an older version could not read a stamped file. `phone.siri` is already in every shipped schema.

## Proof

- New install: Siri is refused, then allowed after the switch, and still off after a second start and after a reset.
- Existing file without the key: on after the step. With `false`: still off. Running the step twice changes nothing.
- `data-migration-gate.test.ts`, settings tests, and the iPhone, Mac and Android settings tests that read `setting-rows.json`.

## Not included

Isolated agents by default: it only runs supported OpenRouter models, so agents on Claude or ChatGPT would not start. Back with the owner.
