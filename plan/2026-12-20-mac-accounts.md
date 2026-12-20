# Mac AI accounts [IMPLEMENTING]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/mac-unified-ai-accounts

## Milestones

- [ ] Replace the two menu shortcuts with AI accounts. Reuse the standalone Agents step with its accounts, original provider choices, advanced controls and Done. Keep onboarding focused and cover old links. Keep choices, off, sign-out confirmations and added instances intact. Prevent overlapping operations.
- [ ] Use a single private Life Codex home for memory, voice summaries and the primary embedded Codex instance on a clean new Mac setup choosing ChatGPT. Keep native personal Codex and all existing Life logins untouched. A Mac with preexisting accounts stays separate unless the person explicitly links to the Life memory login. Show that choice and consequences, including sign-out scope, before linking. No merging, copying or deleting credentials, no switching providers, no extra grants. No change to Windows, Claude, custom instances, or other providers. Existing default T3 installations keep native homes until explicit linking.
- [ ] Record only the Mac's link choice locally. Read it consistently in current readiness, login, helper and runtime paths. Opt in before first service start where possible, or restart safely after success. Don't claim success from sign-in alone. Never allow a failed link to silently select another account. T3 owns its instances and login. Keep normal agent setup CRUD and honor explicit choices. Fail closed if Life's private memory/summary home can load personal instructions. Test with disposable homes, no real login. Keep verified managed Codex, no tools, empty workspace and synthetic CLI isolation checks. Cover fresh and existing setup, cancellation and retries, sign-out, voice, added providers and unavailable accounts. Update relevant docs and boundaries.

## Isolation

- Scope the embedded T3 change to the primary Codex instance with no custom home, shadow home or explicit environment override in a reviewed pinned patch. Pass a Life-only path at launch for linked Macs. Never set server-wide CODEX_HOME or write T3 settings. Keep added accounts' native overlay behaviour and Add Account. Exercise separate primary and added homes through login, status, launches and logout on fixtures. Keep existing session storage untouched.
- Check the active private home at each memory/summary use in addition to the CLI probe. Fail closed on redirected or unreadable homes, AGENTS.md or AGENTS.override.md including dangling symlinks. Cover contamination after verification. Do not copy auth, use the personal Codex folder for these calls or accept a custom endpoint. Show pending changes until services use the chosen home.
