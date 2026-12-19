# Agent choices per area or project

`settings.json` gains the optional `agentService.scopes` (`{"area:<id>" | "project:<id>": {selection?, allowed?}}`). Additive: absent means no scope limits or picks anything, as before; nothing converts. His built-in defaults (`BUILT_IN_SELECTIONS`) fill only what is unset, at read, and are never written. The agent service keeps a rebuildable `turn-recipients.json` beside `root-sessions.json` (each turn thread's allowed instances, for the send guard's hook). The main session's default reasoning becomes `medium`, read at each turn; no stored value changes.
