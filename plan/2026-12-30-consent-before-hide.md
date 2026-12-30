# Apply paired consent before Vault suspension [DONE]

Created: 2026-12-30
Updated: 2026-12-30
Branch: t3/privacy-hide-order

## Milestones

- [x] Refresh order · D01

On iPhone and Mac, a successful settings flight can finish before the caller finishes hiding codes. An older enabled view can resume after a newer remote refusal and restore local collection because remote reads do not increment the local write version. A local revoke already increments it. Host checks remain separate.

In LifeStore.rereadSettings apply both current period decisions and reset trackers synchronously before the first suspension in the successful current-client block. Keep updateHidden awaited immediately after those synchronous operations, under that same guard with both chat and person references. Preserve cancellation-safe hiding, unchanged answers, search cleanup, failure and pairing behavior. No Vault changes, new state, adapters, UI, or wire changes. Android has no such Apple await.

Use a synthetic Swift harness on the build Mac with the actual successful-response block and ReportingPeriod, delayed hide, newer off, cancellation, local revoke, changed pairing and normal re-enable. Check both categories and hide completion before return, before and after the edit. Keep a focused source-order regression check at the app boundary alongside the existing period behavior tests. Verify the shared build and hosted static gate. Revert the ordering change alone if necessary, with no data conversion.

The shared response block now applies both reporting decisions before awaiting the same Vault hide. The synthetic Swift replay went from two to five passing cases. A newer refusal, cancellation during a hide and a delayed refusal now pass alongside local revoke and pairing replacement. All five LifeStore checks passed.
