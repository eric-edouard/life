# Life.app

The macOS menu-bar app (SwiftUI, macOS 14+) that installs and runs Life.

- `Sources/LifeApp`: the app, one line each:
  - `LifeApp.swift`: the app and its one scene (the menu bar item), Sparkle's updater, and setup's first opening.
  - `SetupWindow.swift`: the setup window, its model (`Setup`), its steps and the state a flow runs through.
  - `SetupSteps.swift`: one view per setup step, from this Mac to his phone.
  - `SetupParts.swift`: the pieces the steps are drawn from (the page, its parts, the question, the cards, the rows).
  - `MenuBar.swift`: the menu-bar window (one row per integration that is on, the Voice export and import, setup and Quit)
    and the L in the menu bar, with the flag's dot while something is broken.
  - `Integration.swift`: one integration as `/status/integrations` serves it, its state, its helpers and its icon.
  - `Brand.swift`: Life's colours, type, radii and the L, copied from `assets/brand/tokens.css` (`docs/brand.md`).
  - `Helper.swift`: runs the helper with `LIFE_CODE_DIR`, `LIFE_OWNER_DATA_DIR` and `LIFE_STATE_DIR` (Life's secrets are
    files there), and decodes its `app` and `computer` answers and the gateway's status reads.
  - `Supervisor.swift`: keeps the helper commands a host keeps running (`supervised`), starts the nightly tick at its
    interval, and reads `life app` and the integrations every minute.
- `Sources/LifeEventKit`: `life-eventkit`, the permissions helper: one-shot commands for an access card (`access status|ask`) and the Past calendar through EventKit.
- The app never reads Life's files: it asks the helper (`life app`, `life settings`, …).

Build it from the repository root with `bun scripts/app.ts [out]` (it fetches the pinned Sparkle, compiles the helper
and signs with `LIFE_SIGN_IDENTITY`, else ad hoc). Releases: `docs/releasing.md`.
Downloads and the built git are kept in `~/Library/Caches/app.life.build`; deleting it makes the next build fetch them again.
