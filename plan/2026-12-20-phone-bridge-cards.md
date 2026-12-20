# In-app messaging sign-in [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/phone-bridge-cards

Open and reconnect already-added messaging networks in Life on the phone from Home, linked cards and Settings. Keep the existing owner-only sign-in and PIN confirmation. Initial installation, missing app keys and unrelated OS permissions retain their setup routes. Desktop integration rows remain independent.

## Milestones

- [x] Cards · Generate phone-only recovery cards and remove obsolete desktop dispatch and renderers. Parse queued machine steps separately so an obsolete step cannot hide valid access or setup steps. Preserve the underlying open cards and avoid live data edits.
- [x] Surfaces · Check all phone entrances and shared wording, fixtures and documentation. Remove obsolete directions and keep genuine setup and reachability errors accurate.
- [x] Proof · Exercise signed-out and unlinked cards, active PIN, mixed queued steps, setup, stale choices, unrelated permissions and phone routes. Search the resulting tree and verify main separately from device availability.

Independent plan review passed. Synthetic checks covered the inbox, mixed handoff queues, Settings without chats, sign-in and PIN fixtures, offline chat notices, Mac menu and Windows tray. The release and live provider login are separate from these checks. Rollback is by reverting the change. Phone sign-in keeps the existing token, connector and credential boundaries.
