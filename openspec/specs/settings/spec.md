# Manage access and settings Specification

## Purpose

Control connections, instructions and notifications.

## Requirements

### Requirement: Change a setting

Life SHALL apply that setting without changing unrelated preferences.

Related sources: [LiveSettingRow.swift](../../../apps/ios/Life/Settings/LiveSettingRow.swift), [settings-gate.ts](../../../apps/server/src/host/settings/settings-gate.ts), [testSettingsChangeOneSetting](../../../apps/ios/LifeE2E/Flows.swift#L179)

#### Scenario: Change a setting

- **WHEN** the owner changes one phone setting
- **THEN** Life will apply that setting without changing unrelated preferences

### Requirement: Review paired apps

Life SHALL list the apps linked to this Life.

Related sources: [PairedApps.swift](../../../apps/ios/Life/Settings/PairedApps.swift), [testSettingsMacStepAndPairedApp](../../../apps/ios/LifeE2E/Flows.swift#L201)

#### Scenario: Review paired apps

- **WHEN** the owner opens the paired apps page
- **THEN** Life will list the apps linked to this Life

### Requirement: Review instructions

Life SHALL show prior instructions for review.

Related sources: [InstructionsPage.swift](../../../apps/ios/Life/Settings/InstructionsPage.swift), [InstructionsHistoryPage.swift](../../../apps/ios/Life/Settings/InstructionsHistoryPage.swift)

#### Scenario: Review instructions

- **WHEN** the owner opens instruction history
- **THEN** Life will show prior instructions for review

### Requirement: Open a notification

The phone SHALL route to the corresponding content using its identifiers.

Related sources: [apns-request.ts](../../../apps/push-relay/apns-request.ts), [NotificationRoute.swift](../../../apps/ios/LifeWire/Sources/LifeWire/Models/NotificationRoute.swift), [NotificationRouteTests.swift](../../../apps/ios/Kit/Tests/LifeConnectorTests/NotificationRouteTests.swift)

#### Scenario: Open a notification

- **WHEN** the owner follows a supported notification
- **THEN** the phone will route to the corresponding content using its identifiers

### Requirement: Inspect connection problems

The phone SHALL make connection information available for troubleshooting.

Related sources: [ConnectionPage.swift](../../../apps/ios/Life/Settings/ConnectionPage.swift), [DiagnosticsView.swift](../../../apps/ios/Life/Settings/DiagnosticsView.swift)

#### Scenario: Inspect connection problems

- **WHEN** the owner opens diagnostics
- **THEN** the phone will make connection information available for troubleshooting
