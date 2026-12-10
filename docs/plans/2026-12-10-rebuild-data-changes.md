# Rebuild data changes (10 Dec 2026)

Every change to a stored shape during the architecture rebuild is recorded here (what changed, and how the owner's existing data maps to it) so one final migration can be written at the end of the rebuild.

- **Retired startup release steps deleted (`apps/server/src/host/migrate.ts`):** removed all seven one-time release steps (`migrateSettingsFile`, `migrateCorrections`, `migrateMatterNames`, `migrateDecisionNames`, `migrateDraftFiles`, `migrateMessageSenders`, `migrateDecisionEventTags`) and `runReleaseMigrations` under the rebuild ruling.
  - **Already run on owner's data (historical mapping if older pre-Dec-2026 copies are replayed/restored):** drop retired `settings.json` keys (`agents`, `notifications`, `aura`); rewrite `corrections.jsonl` (`not-worth-naming` -> `decision-dismissed` `name:<key>`, `check-dismissed` -> `decision-dismissed`, `attention:` -> `matter:`); rewrite `ledger.jsonl`/`complaints.jsonl` (`card`/`decision` kinds); rewrite `decisions.jsonl` (`draft.file` -> `draft.files`); backfill `matter-log.jsonl` cited-message senders.
  - **PENDING for final archive migration (`calendar.migrate.decision_tags` / `migrateDecisionEventTags`):** NO proof this ran on the owner's Google Calendar (only a 9 Dec keyring-timeout failure in logs). Final migration must still retag existing calendar events with private extended property `lifeOutput=card` to `lifeOutput=decision` (and `lifeDecision`).
- `derived/quick-suggestions/*.json` (rebuildable cache): its key names `messaging-quick-suggestions.v2` (v1's text,
  edited in place by #2947, renamed unchanged), so every cached suggestion is made again on next open. Map: nothing;
  delete the folder or let the 14-day sweep take the old files.
# Rebuild data changes

Every change to a stored shape during the 10 Dec 2026 rebuild, one line each: what changed, and how the owner's
existing data maps to it. The final archive migration is written once, from this list.

- Life's derived voice store (`derived/watch/voice.sqlite`): versioned by `PRAGMA user_version` (3, #2958). A file at
  any other version refolds: the feed's tables are rebuilt from the voice server, marks are kept, and `turns.seen_at`
  is carried through `refold_turn_seen`. No mapping needed.
