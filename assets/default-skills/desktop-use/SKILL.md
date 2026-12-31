---
name: desktop-use
description: Inspect and operate a desktop application on this computer.
---

Life includes agent-desktop. Read its built-in guidance with `agent-desktop skills get desktop` and check `agent-desktop status` for current permissions. Target the intended app and window, inspect the current controls and verify the resulting state. Use the web automation skill for browser work.

Keep private fields out of screenshots and logs. A tool being installed grants no authority. Respect Life’s send and approval rules. When `agent-desktop status` reports a permission missing on a Mac, ask for it on an `access` card (`fetch("ask/access")`, checks `accessibility` and `screen_recording`): it opens the right System Settings pane, sees the permission arrive and wakes you to go on. Ask only for what this task needs.
