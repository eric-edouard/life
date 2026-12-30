# Set up and control access evidence

Tests are related checks. Historical runs refer to a specific revision and do not certify a journey on the current build.

## LIFE-J007

Set up the computer and resume incomplete steps

Evidence: [ComputerStep.swift](../../../apps/mac/Sources/LifeApp/SetupSteps/ComputerStep.swift), [setup-steps.js](../../../apps/server/src/host/windows/setup/setup-steps.js), [SetupView.swift](../../../apps/mac/Sources/LifeApp/SetupSteps/SetupView.swift), [MenuBar.swift](../../../apps/mac/Sources/LifeApp/MenuBar.swift), [setup-server.ts](../../../apps/server/src/host/windows/setup-server.ts)

Related tests: [setup-server.test.ts](../../../apps/server/src/host/windows/setup-server.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `setup-server.test.ts`.

## LIFE-J008

Pair a phone and recover a failed attempt

Evidence: [OnboardingStore.swift](../../../apps/ios/Life/Onboarding/OnboardingStore.swift), [PairingSheet.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/pairing/PairingSheet.kt), [QRScannerView.swift](../../../apps/ios/Life/Onboarding/Phone/QRScannerView.swift), [PairOtherOptionsSheet.swift](../../../apps/ios/Life/Onboarding/PairOtherOptionsSheet.swift), [LinkAction.swift](../../../apps/ios/Kit/Sources/LifeNavigation/Navigation/LinkAction.swift), [Pairing.kt](../../../apps/android/app/src/main/kotlin/com/ericedouard/life/Pairing.kt)

Related tests: [OnboardingFlowMachineTests.swift](../../../apps/ios/Kit/Tests/LifeOnboardingTests/OnboardingFlowMachineTests.swift), [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift), [PairingTest.kt](../../../apps/android/app/src/test/kotlin/com/ericedouard/life/PairingTest.kt)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `PairingTest.kt`.

iOS examples: `testPairByLink`, `testBadPairingKeepsTheOld`, `testNoTabBarUntilPaired`.

## LIFE-J009

Connect an assistant or withdraw its access

Evidence: [ConnectedAppsPage.swift](../../../apps/ios/Life/Settings/Areas/ConnectedAppsPage.swift), [MenuBar.swift](../../../apps/mac/Sources/LifeApp/MenuBar.swift), [oauth.ts](../../../apps/server/src/host/connector/oauth.ts)

Related tests: [pairing-tools.test.ts](../../../apps/server/src/host/http/tools/pairing-tools.test.ts), [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift), [oauth.test.ts](../../../apps/server/src/host/connector/oauth.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `pairing-tools.test.ts`.

iOS examples: `testSettingsMacStepAndPairedApp`.

## LIFE-J010

Choose a remote address and diagnose connectivity

Evidence: [MacReach.swift](../../../apps/ios/Kit/Sources/ServerAPI/MacReach.swift), [DiagnosticsView.swift](../../../apps/ios/Life/Settings/DiagnosticsView.swift), [ConnectionPage.swift](../../../apps/ios/Life/Settings/ConnectionPage.swift), [AddressStep.swift](../../../apps/mac/Sources/LifeApp/SetupSteps/AddressStep.swift)

Guides: [connect.md](../../../docs/use/connect.md)

Related tests: [MacReachTests.swift](../../../apps/ios/Kit/Tests/UploadTests/MacReachTests.swift), [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift)

iOS examples: `testOutOfReachIsATurn`.

## LIFE-J011

Recover a signed-out account or failed service

Evidence: [NetworkSignInView.swift](../../../apps/mac/Sources/LifeApp/NetworkSignInView.swift), [MenuBar.swift](../../../apps/mac/Sources/LifeApp/MenuBar.swift), [tray.ts](../../../apps/server/src/host/windows/tray.ts)

Related tests: [network-sign-in.test.ts](../../../apps/server/src/host/bridges/network-sign-in.test.ts), [tray.test.ts](../../../apps/server/src/host/windows/tray.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `network-sign-in.test.ts`, `tray.test.ts`.

## LIFE-J012

Choose profile details, language and reading preferences

Evidence: [SettingsRoutes.swift](../../../apps/ios/Kit/Sources/LifeNavigation/Navigation/SettingsRoutes.swift), [StructuredSettingEditor.swift](../../../apps/ios/Life/Settings/StructuredSettingEditor.swift), [TextSizePage.swift](../../../apps/ios/Life/Settings/Areas/TextSizePage.swift), [PhonePages.swift](../../../apps/ios/Life/Settings/PhonePages.swift), [PhoneSettings.swift](../../../apps/ios/Life/Settings/PhoneSettings.swift)

Related tests: [Flows.swift](../../../apps/ios/LifeE2E/Flows.swift)

iOS examples: `testSettingsChangeOneSetting`.

## LIFE-J013

Set a rule for everything, a chat or a matter and restore a revision

Evidence: [SettingWrites.swift](../../../apps/ios/Life/Settings/SettingWrites.swift), [InstructionsHistoryPage.swift](../../../apps/ios/Life/Settings/InstructionsHistoryPage.swift), [HowLifeHandles.swift](../../../apps/ios/Life/Settings/HowLifeHandles.swift)

Related tests: [instruction-tools.test.ts](../../../apps/server/src/host/http/tools/instruction-tools.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `instruction-tools.test.ts`.

## LIFE-J014

Choose when Life starts, updates or stops

Evidence: [MenuBar.swift](../../../apps/mac/Sources/LifeApp/MenuBar.swift), [launch-at-login.ts](../../../apps/server/src/host/windows/launch-at-login.ts), [update.ts](../../../apps/server/src/host/windows/update.ts)

Related tests: [update.test.ts](../../../apps/server/src/host/windows/update.test.ts)

Historical run: [Related files on 118a861c3](../../../docs/research/2026-12-12-product-discovery/verification.md) · `update.test.ts`.
