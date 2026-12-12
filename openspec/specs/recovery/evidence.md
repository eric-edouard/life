# Protect and recover evidence

Tests are related checks. Historical runs refer to a specific revision and do not certify a journey on the current build.

## LIFE-J052

Check operating spend and choose providers or limits

Evidence: [spending.ts](../../../apps/server/src/host/outputs/spending.ts), [money-tools.ts](../../../apps/server/src/host/http/tools/money-tools.ts)

Related tests: [spending.test.ts](../../../apps/server/src/host/outputs/spending.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `spending.test.ts`.

## LIFE-J053

Export a phone recording library and restore a separate copy

Evidence: [Backup.swift](../../../apps/ios/Kit/Sources/Export/Backup.swift), [Restore.swift](../../../apps/ios/Kit/Sources/Export/Restore.swift), [BackupView.swift](../../../apps/ios/Life/Export/BackupView.swift)

Related tests: [BackupTests.swift](../../../apps/ios/Kit/Tests/ExportTests/BackupTests.swift)

## LIFE-J054

Move voice recordings between computers

Evidence: [MenuBar.swift](../../../apps/mac/Sources/LifeApp/MenuBar.swift), [export.ts](../../../apps/voice-server/src/backup/export.ts)

Related tests: [export.test.ts](../../../apps/voice-server/src/backup/export.test.ts)

## LIFE-J055

Back up the computer and recover a complete snapshot

Evidence: [BackupStep.swift](../../../apps/mac/Sources/LifeApp/SetupSteps/BackupStep.swift), [backup.ts](../../../apps/server/src/host/backups/backup.ts), [restore.ts](../../../apps/server/src/host/backups/restore.ts)

Guides: [backup.md](../../../docs/use/backup.md)

Related tests: [restore.test.ts](../../../apps/server/src/host/backups/restore.test.ts)

## LIFE-J056

Move the whole installation to a new Mac

Evidence: [export.ts](../../../apps/server/src/host/backups/export.ts), [import-data.ts](../../../apps/server/src/host/backups/import-data.ts)

Guides: [move.md](../../../docs/use/move.md)

Related tests: [export.test.ts](../../../apps/server/src/host/backups/export.test.ts), [restore.test.ts](../../../apps/server/src/host/backups/restore.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `export.test.ts`.
