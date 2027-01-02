# Confirm computer password deletion [REVIEWING]

Created: 2027-01-02
Updated: 2027-01-02
Branch: t3/vault-delete-feedback

## Milestones

- [x] Delete · A tap in Your Vault must remove only the confirmed computer’s credential or leave a retryable failure visible. Check the pairing again on confirmation. Apple accepts Keychain success or already missing only. Preserve the row on a refused write even when a read would also fail. Android checks the result of the preferences commit and rolls back a failed write before marking the shared Unlock state forgotten. Keep automatic refusal and unpair cleanup, authentication, host settings and device-only storage unchanged. No data migration. The Mac app has no phone Unlock credential.
- [ ] Verify · Cover stored, already absent, failed deletion and retry, including blocked reads on Apple and a failed commit on Android. Review the phone settings paths, run native checks, strict independent review, exact-head static gate, merge and verify on main.

No sync or recovery changes in this repair. Use synthetic data only. Do not copy passwords into errors or logs.

Independent review identified a pending-save race. Both phones will use the shared Unlock store with the link captured before confirmation, mark memory forgotten and invalidate in-flight saves on confirmed removal or absence only. Exercise a stale confirmation and an intervening delete during save. Turning off the host switch remains independent.
