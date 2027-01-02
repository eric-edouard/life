import LifeSettingsMeta
import Capture
import CaptureTypes
import Foundation
import Incidents
import LifeNavigation
import LifeOnboarding
import LifeReadState
import LifeWire
import OwnerSettings

extension HeyLifeSetup {
    /// What the phone's stores hold now. The readiness is read by whoever shows it, and can still be missing.
    @MainActor init(
        sync: SyncStore, capture: CaptureStore, life: LifeStore, readiness: HeyLifeReadiness?,
        isPendantAway: Bool = false, hasPendantElsewhere: Bool = false
    ) {
        let view = life.settings.value
        self.init(
            needsWords: view?.setupSteps?.first { $0.id == "transcription" }?.state.isToDo == true,
            voice: sync.voiceChecks.hasProfile.map { $0 ? .known : .unknown },
            hasPendant: capture.hasKnownPendant || hasPendantElsewhere,
            isOn: view?.setting(SettingsMap.heyLife)?.value.isOn ?? sync.feed.switches?.heyLife,
            readiness: readiness, isComputerAway: life.isOutOfReach, isPendantAway: isPendantAway,
            isAISignedOut: Self.isAISignedOut(life.integrations.value), hasHeard: sync.lastWakeHeardAt != nil)
    }
}

extension CaptureFacts {
    @MainActor func reading(at now: Date) -> PendantReading {
        let alerts = Settings.shared.alerts
        return PendantReading(
            status: status, context: context, recordingSince: recordingSince,
            lowBatteryPercent: alerts.lowBattery ? alerts.lowBatteryPercent : nil, now: now)
    }

    /// Really out of reach: an Omi resting between two syncs is not.
    func isAway(_ reading: PendantReading) -> Bool {
        let isResting = if case .resting = status.connection { true } else { false }
        return reading.state == .outOfRange || reading.state == .notConnected && !isResting
    }
}
