# Keep phone and computer updates reachable [REVIEWING]

Created: 2026-12-29
Updated: 2026-12-29
Branch: fix/ota-compatible-release

Keep serving a usable phone build while the signed computer feed catches up. Preserve the existing authenticated computer update route when the phone also needs an update.

## Milestones

- [x] Preserve compatible OTA builds · Carry the newest complete build per distinct host requirement in the staged release, newest first. Stop after the first verified compatible build, preserving pending requirements across unknown readings. Use hard links for immutable files on the same volume. Test partial catch-up across three requirements and publishing while unknown. Select by the installed host at request time, including status, versioned manifest, IPA, events and notifications. Keep publisher verification of the candidate distinct from the ordinary offer. Preserve bundle identity, rollback, and the blocked state when no build can be verified. Test two replacements, unknown host, host catch-up and failed publication.
- [x] Keep server updates reachable from old phones · Use the existing paired host-update check and eligible offer and explicit check alongside phone-first advice on Apple and Android. Preserve authentication, offer binding, desktop-only, recovery and in-progress restrictions. Test an old phone with and without a valid offer and verify the existing minimal gateway.
- [ ] Test, review and land both fixes · Check the release and client paths with synthetic cases and independent review. Roll out through normal releases. Already installed clients need a compatible build before they gain new controls.
