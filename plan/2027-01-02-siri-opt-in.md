# Siri off for new installs

[PLAN]

## Goal

The owner approved on 2 Jan 2027: new users start with **Siri** off. Existing installs keep what they have.

## Today

`phone.siri` is optional and absent means on (`main-session-requests.ts` refuses only `false`; `setting-rows.json` defaults to `true`). Most files hold nothing, so an existing install and a new one look the same.

## Change

1. Absent means off. `setting-rows.json` defaults to `false` and the host lets Siri through only when `phone.siri === true`. iPhone already reads the host's value and treats unknown as off.
2. One step in the settings owner (`migrateSettingsFile`, which runs at startup admission and staged restore, under the lock, with a dated backup): a file from before this change with no `phone.siri` gets `true`. An explicit `false` stays.
3. The step needs to know a file predates the change, or it would turn Siri on for a new install at its second start, or after a reset to default. Each settings write stamps `siriOptIn: true`. The step runs only on a file without the stamp, then adds it. A missing file is a new install: nothing to convert.
4. A restored backup without the stamp keeps Siri on, as it was when saved.
5. Update the setting's words, `docs/SECURITY.md`, the docs site pages, and `PRIVACYANDSECURITY.md` if it mentions Siri.

## Open points for review

- Is there a simpler marker than a stamp on every write?
- Older versions parse settings strictly or drop unknown keys: can a rollback still read the stamped file (`scripts/packaging/rollback-shape.ts`)?
- Can anything write `settings.json` before startup admission on an existing install, and so stamp it unconverted?
- Is a new install's file ever created without the stamp (Windows setup, `init`, seeds)?

## Proof

- New install: Siri is refused, then allowed after the switch, and still off after a second start and after a reset.
- Existing file without the key: on after the step. With `false`: still off. Running the step twice changes nothing.
- `data-migration-gate.test.ts`, settings tests, and the iPhone, Mac and Android settings tests that read `setting-rows.json`.

## Not included

Isolated agents by default: it only runs supported OpenRouter models, so agents on Claude or ChatGPT would not start. Back with the owner.
