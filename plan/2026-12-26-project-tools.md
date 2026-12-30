# Ready to start a project [IMPLEMENTING]

Created: 2026-12-26
Updated: 2026-12-26
Branch: move/ready-project-tools

A fresh Life installation should be able to write, build and test a small project, use browser and desktop tools and discover the instructions it ships. No developer setup. A broken or unchecked installation must never give an all-clear. Optional accounts, notification consent and personal customizations are outside this check.

1. Stage npm, pnpm and Stagehand browser from a separate frozen, integrity-checked dependency set without install scripts, plus pinned verified agent-desktop release files for each supported target. Do this at app packaging, after copying cached T3 and before signing, without modifying T3's upstream package tree. Use shipped Node and Life's Bun mode through private launchers on the embedded agents' PATH (Windows cmd and POSIX). No runtime downloads for these tools, no user shell edits, no inherited personal skills or credentials. Include licenses. Keep permission prompts and sign-ins on demand.
2. Ship project and desktop guidance alongside web and design skills, expose through the existing common agent instructions, and remove redundant bootstrap advice. Keep authority and tool guards intact.
3. Check installed tools through the same private paths with bounded, offline version probes from a neutral cwd and a small environment. Check required skills against the same registry. Reuse results briefly to avoid shelling out on every overview refresh. Fold failure or uncertainty into the Agents node, retaining work facts, stopped priority and honest headlines. No new wire fields or action. Never gate agent turns. Recovery by restoring the app bundle, recheck after cache expiry.
4. Check a clean environment build, helper launches and skills, Windows layout and quoting, missing and nonzero tools, unreadable skills, timeout, recovery and overview priority. Use synthetic single-file tests, installed smoke where available and hosted platform checks. Roll back by replacing the application. No data migration.

## Revision 2

- Stage in a temporary directory outside the monorepo via frozen Bun lock, hoisted, no scripts, no optional dependencies and no hardlinks. The integrity-pinned agent-desktop 1.2.0 npm archive already includes the native programs. Copy only the matching CLI and adjacent Mac helper, drop its multi-platform bin directory and .bin links. Mac minimums verified as 11.0 arm64 and 10.12 x64. Windows x64 binary present. Stagehand browser 0.12.0 and npm 11.21.3 ran without optional deps or scripts. Use pnpm 10.32.1 (JS) since 12 uses optional native programs. Fail target packaging on unsuccessful native smoke, including Windows on Windows.
- Put launchers and desktop binary in t3/bin ahead of personal PATH on both platforms. Put JS dependencies under t3/project-tools. Bun launcher sets BUN_BE_BUN=1 and invokes LIFE_BUN. Stage after copying T3, before the existing Mac signing loop. Windows verifies its input tree before adding tools to the app copy. Repack preserves packaged contents. Missing T3 on a compiled host is broken. Source checkouts have no installer to evaluate.
- Check every 60s with zero stale grace via factWithin. Probe concurrently with per-command timeout under 2500ms, no inherited home configuration, both telemetry opt-outs, from private install cwd. Broken or unknown tools preclude all-clear even with agents turned off. Stopped service wins. Use a typed internal headline input to disambiguate tool failure. Single core skill registry in paths.ts for frontend-design, web-automation, project-work and desktop-use. Concise references on full turns only. Keep headless browser provisioning distinct from the installed CLI.

## Revision 3

Adopt the reviewer's remaining correction directly. Ship both extensionless sh and cmd launchers on Windows and smoke-test both shells on Windows. The desktop executable imports VCRUNTIME140.dll, so declare the x64 VC runtime to the Windows installer.
