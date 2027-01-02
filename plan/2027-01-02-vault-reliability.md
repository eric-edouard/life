# Vault reliability [REVIEWING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/vault-system-audit
PRs: pending

Keep device stores, explicit consent, provider isolation and the existing recovery protocol. No migration, automatic credential use, new provider, network recipient or plaintext export. Pilot upgrades must keep existing records readable. One coordinated PR for host and native clients.

## Milestones

- [x] Provider · Cancel opening 1Password browsers on disconnect or reconnect. Register close before navigation, check generation at launch, before fill and submit and after return. Exercise delayed launch and cancellation during navigation, form sign-in unaffected, retained sessions still available. Both settings views distinguish missing or outdated CLI even with a token, keep Disconnect and describe its scope.
- [x] Recovery · Defer first enrollment until key acknowledgement, reusing the displayed key. Allow verified recovery over an abandoned empty journal only after checking host identity and all records. Never replace pending, confirmed or deleted state. Cover cancel on A, save on B, wrong and correct key on A. Show outstanding deletions through offline, restart and retry until host readback. Derive uncertainty from durable deletion IDs until checked, distinguish pending saves. Exercise offline, lost reply, reconnect and older restore.
- [x] Import · Treat item metadata as unknown password age. Preserve held passwords and first ambiguous duplicate. Exercise both clients with shared synthetic cases including renamed items, missing dates and distinct sites. Deduplicate cards by number and expiry in memory, select by row, use persistent refs and sealed record identity for stored rows. Compare matching display candidates under owner authentication before skipping. Fail closed on cancellation. Allow distinct matching faces with a unique Keychain account suffix on collision, keep old accounts readable. Test identical and different cards, isolated deletion and fill.
- [x] Settings · Distinguish Keychain read failure from empty and deletion failure from success. Preserve visible rows on failure, clear on lock. Cover failed delete plus failed reload, success and missing items.
- [ ] Delivery · Run focused synthetic checks, inspect affected surfaces, verify platform parity, independent strict review, exact-head static gate, merge and verify default branch with intent-verifier. Repair and repeat until clear.

## Evidence and recovery

Use synthetic fixtures only. Exercise both host OS paths where available. Record test gaps separately. Keep source messages, local copies and tombstones intact on failure. Never roll back by removing saved data. Forward-fix any client that cannot read newer records. No release gate bypass. Independent plan review passed after clarifying matching card choices.

## Collision choices

Use numbered choices in transfer order for matching incoming rows and assign stable saved card numbers in insertion order within each matching face (first defaults to 1, new ones take the next free higher number). Keep that ordinal in the Apple account suffix or an optional Android field. Include expiry in the fill picker. Show the saved ordinal for collisions in settings, confirmation and fill, including after reload. Never disclose more card data. Test two distinct visible choices and the selected record after deleting the other. Existing items need no rewrite.

Host sign-in regression suite passed with synthetic provider and browser. Shared transfer cases and native controller and storage checks added. Native execution and independent review pending.
