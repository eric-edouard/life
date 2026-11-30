import LifeConnector
import LocalAuthentication
import OwnerSettings
import ServerAPI
import SwiftUI

/// A setting Life set on his words, from the answer to his ask (`MainSessionAct`, `PHONE_SETTINGS` on the server): kept
/// where his settings block's own rows keep it, never noted back to Life (it knows). Face ID before Send turns off only
/// after his Face ID, as a send asks it; on, at once.
@MainActor enum PhoneSettings {
    static func apply(_ act: MainSessionAct, sync: SyncStore) {
        switch act {
        case .aura(let aura): AuraPreview.shared.keep(aura)
        case .setting(let key, let value): Task { await set(key, value, sync: sync) }
        default: break
        }
    }

    private static func set(_ key: PhoneChange.Key, _ value: PhoneChange.Value, sync: SyncStore) async {
        let isOn = value == .on
        switch key {
        case .threadLayout:
            guard let layout = ThreadLayout.allCases.first(where: { $0.change == value }) else { return }
            UserDefaults.standard.set(layout.rawValue, forKey: ThreadLayout.key)
        case .appearance:
            guard let appearance = Appearance.allCases.first(where: { $0.change == value }) else { return }
            UserDefaults.standard.set(appearance.rawValue, forKey: Appearance.key)
        case .faceIDBeforeSend:
            if !isOn {
                let reason = "Turn off Face ID before Send"
                guard
                    (try? await LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason)) == true
                else { return }
            }
            AppGroup.defaults.set(isOn, forKey: AppGroup.Key.asksFaceIDToSend)
        case .halo: AuraPreview.shared.isOn = isOn
        case .dictation:
            guard let heard = ServerClient.Switches.DictationHeard(rawValue: value.rawValue) else { return }
            await sync.perform(.switches(dictationHeard: heard))
        case .transcription: await sync.perform(.switches(transcription: isOn))
        case .openAppReminder:
            guard let minutes = value.number else { return }
            await sync.perform(.switches(openAppAfterMinutes: minutes))
        case .pendantBatteryWarning:
            guard let percent = value.number else { return }
            Settings.shared.alerts.lowBattery = percent > 0
            if percent > 0 { Settings.shared.alerts.lowBatteryPercent = percent }
        case .pendantStorageWarning:
            guard let used = value.number else { return }
            Settings.shared.alerts.lowPendantStorage = used > 0
            if used > 0 { Settings.shared.alerts.lowPendantStoragePercent = 100 - used }
        case .location, .notifications, .microphone, .bluetooth, .appleHealth, .opened: return
        }
    }
}
