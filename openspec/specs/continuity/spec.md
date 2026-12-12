# Protect and recover data Specification

## Purpose

Keep backups, restore an installation and control historical processing.

## Requirements

### Requirement: Back up Life

Life SHALL create encrypted snapshots covering memory, state and archive.

Related sources: [backup.ts](../../../apps/server/src/host/backups/backup.ts), [backup.md](../../../docs/use/backup.md)

#### Scenario: Back up Life

- **WHEN** the owner configures a supported backup folder
- **THEN** Life will create encrypted snapshots covering memory, state and archive

### Requirement: Restore Life

Life SHALL recover saved data and identify credentials that need reconnecting.

Related sources: [restore.ts](../../../apps/server/src/host/backups/restore.ts), [backup.md](../../../docs/use/backup.md)

#### Scenario: Restore Life

- **WHEN** the owner restores a snapshot on a new installation
- **THEN** Life will recover saved data and identify credentials that need reconnecting

### Requirement: Control historical processing

Life SHALL bound the work by the configured history and available budget.

Related sources: [backfill.ts](../../../apps/server/src/host/night/backfill.ts), [spending.ts](../../../apps/server/src/host/outputs/spending.ts)

#### Scenario: Control historical processing

- **WHEN** the owner elects to process older material
- **THEN** Life will bound the work by the configured history and available budget

### Requirement: Receive a report

Life SHALL use the configured report delivery path.

Related sources: [report.ts](../../../apps/server/src/host/outputs/report.ts), [settings.md](../../../docs/use/settings.md)

#### Scenario: Receive a report

- **WHEN** the owner configures email reports
- **THEN** Life will use the configured report delivery path
