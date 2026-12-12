# Connect a device Specification

## Purpose

Set up the computer that holds Life and pair a client.

## Requirements

### Requirement: Set up a Mac

Life SHALL guide setup and expose integration status in the menu bar.

Related sources: [SetupWindow.swift](../../../apps/mac/Sources/LifeApp/SetupWindow.swift), [MenuBar.swift](../../../apps/mac/Sources/LifeApp/MenuBar.swift)

#### Scenario: Set up a Mac

- **WHEN** the owner opens Life for the first time on Mac
- **THEN** Life will guide setup and expose integration status in the menu bar

### Requirement: Set up Windows

Life SHALL serve setup locally and expose controls in the tray.

Related sources: [setup-server.ts](../../../apps/server/src/host/windows/setup-server.ts), [tray.ts](../../../apps/server/src/host/windows/tray.ts)

#### Scenario: Set up Windows

- **WHEN** the owner starts the Windows installation
- **THEN** Life will serve setup locally and expose controls in the tray

### Requirement: Pair an iPhone

The phone SHALL open the thread for that Life.

Related sources: [OnboardingFlowView+Pair.swift](../../../apps/ios/Life/Onboarding/OnboardingFlowView+Pair.swift), [testPairByLink](../../../apps/ios/LifeE2E/Flows.swift#L8)

#### Scenario: Pair an iPhone

- **WHEN** the owner approves a valid pairing link
- **THEN** the phone will open the thread for that Life

### Requirement: Reject a bad pairing

The previous connection SHALL remain usable.

Related sources: [OnboardingStore.swift](../../../apps/ios/Life/Onboarding/OnboardingStore.swift), [testBadPairingKeepsTheOld](../../../apps/ios/LifeE2E/Flows.swift#L22)

#### Scenario: Reject a bad pairing

- **WHEN** the owner cancels after a failed pairing attempt
- **THEN** the previous connection will remain usable

### Requirement: Connect an assistant

Life SHALL check its access before handling the request.

Related sources: [connector-http.ts](../../../apps/server/src/host/connector/connector-http.ts), [tool-call.ts](../../../apps/server/src/host/connector/tool-call.ts)

#### Scenario: Connect an assistant

- **WHEN** a paired client calls a connector tool
- **THEN** Life will check its access before handling the request
