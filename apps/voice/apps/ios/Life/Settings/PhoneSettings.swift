import Capture
import LifeConnector
import OwnerSettings
import SwiftUI

/// His phone's own settings (Life's `phone.*`), carried out from each read of `read_settings`: the appearance, how
/// Messaging lists his chats, the Pendant's warnings and "no pendant" where the phone keeps them, the light sent to
/// the Pendant. Life holds them; the phone writes one only through `change_setting`.
@MainActor enum PhoneSettings {
    /// Set once his picks made on the phone before Life held them went up.
    private static let movedKey = "phoneSettingsMoved"
    /// His "no pendant" pick Life hasn't taken yet (it was out of reach): it goes again, never overwritten by a read.
    private static let noPendantUnsentKey = "noPendantUnsent"
    /// His picks going up: the read their write makes is theirs to follow, never a second upload.
    private static var isSending = false

    static func apply(_ view: SettingsView, life: LifeStore, capture: CaptureStore, onboarding: OnboardingStore) {
        // An older Life holds none: his picks stay the phone's until one does.
        guard view.holdsPhoneSettings, !isSending else { return }
        if !UserDefaults.standard.bool(forKey: movedKey) {
            let picks = local(onboarding: onboarding)
            isSending = true
            Task {
                let why = await life.changePhoneSettings(to: picks, onlyUnset: true)
                isSending = false
                // Out of reach, it tries again on the next read; refused, Life's values win.
                guard why == nil || life.whyOutOfReach == nil else { return }
                UserDefaults.standard.set(true, forKey: movedKey)
                carryOut((life.settings.value ?? view).phone, life: life, capture: capture, onboarding: onboarding)
            }
            return
        }
        carryOut(view.phone, life: life, capture: capture, onboarding: onboarding)
    }

    /// His tap on "no pendant" (or "I have one after all"), kept on the phone and written to Life.
    static func setNoPendant(_ hasNone: Bool, life: LifeStore) {
        UserDefaults.standard.set(true, forKey: noPendantUnsentKey)
        let pick = PhoneSettingValues(hasNoPendant: hasNone)
        isSending = true
        Task {
            let why = await life.changePhoneSettings(to: pick, onlyUnset: false)
            isSending = false
            // Refused, Life's value wins; out of reach, it goes again on the next read.
            if why == nil || life.whyOutOfReach == nil { UserDefaults.standard.set(false, forKey: noPendantUnsentKey) }
        }
    }

    private static func carryOut(
        _ phone: PhoneSettingValues, life: LifeStore, capture: CaptureStore, onboarding: OnboardingStore
    ) {
        if let appearance = phone.appearance.map(Appearance.init), appearance != Appearance.stored {
            UserDefaults.standard.set(appearance.rawValue, forKey: Appearance.key)
        }
        // Kept on the phone too, the shape the chat list starts in; both lists read again in the new one.
        if let rows = phone.messagingRows, rows != MessagingRows.kept() {
            UserDefaults.standard.set(rows.rawValue, forKey: MessagingRows.key)
            Task { await life.messaging.show(by: rows) }
        }
        let alerts = Settings.shared.alerts
        if let percent = phone.pendantBatteryWarning, percent != alerts.lowBatteryWarning {
            Settings.shared.alerts.lowBatteryWarning = percent
        }
        if let used = phone.pendantStorageWarning, used != alerts.storageFullWarning {
            Settings.shared.alerts.storageFullWarning = used
        }
        if UserDefaults.standard.bool(forKey: noPendantUnsentKey) {
            setNoPendant(onboarding.record.hasNoPendant, life: life)
        } else if let hasNone = phone.hasNoPendant, hasNone != onboarding.record.hasNoPendant {
            onboarding.setNoPendant(hasNone, writesToLife: false)
        }
        capture.wantedLight = phone.pendantLight.flatMap(LightBrightness.init(rawValue:))
    }

    /// What the phone holds now, as Life's values.
    private static func local(onboarding: OnboardingStore) -> PhoneSettingValues {
        let alerts = Settings.shared.alerts
        return PhoneSettingValues(
            appearance: PhoneSettingValues.Appearance(rawValue: Appearance.stored.rawValue.lowercased()),
            messagingRows: MessagingRows.kept(), pendantLight: Settings.shared.lightBrightnessLevel,
            pendantBatteryWarning: alerts.lowBatteryWarning,
            pendantStorageWarning: alerts.storageFullWarning, hasNoPendant: onboarding.record.hasNoPendant)
    }
}
