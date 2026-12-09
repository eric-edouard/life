import LifeConnector
import LifeUI
import OwnerSettings
import ServerAPI
import SwiftUI

/// A setting Life changed on his words, from the answer to his ask (`MainSessionAct`, `PHONE_SETTINGS` on the server): kept
/// where his settings block's own rows keep it, never noted back to Life (it knows).
@MainActor enum PhoneSettings {
    static func apply(_ act: MainSessionAct, sync: SyncStore, life: LifeStore) {
        guard case .setting(let key, let value) = act else { return }
        Task { await set(key, value, sync: sync, life: life) }
    }

    private static func set(_ key: PhoneChange.Key, _ value: PhoneChange.Value, sync: SyncStore, life: LifeStore) async
    {
        let isOn = value == .on
        switch key {
        case .appearance:
            guard let appearance = Appearance.allCases.first(where: { $0.change == value }) else { return }
            UserDefaults.standard.set(appearance.rawValue, forKey: Appearance.key)
        case .messagingRows: UserDefaults.standard.set(value.rawValue, forKey: "messaging.rows")
        case .dictation:
            guard let heard = ServerClient.Switches.DictationHeard(rawValue: value.rawValue) else { return }
            await sync.perform(.switches(dictationHeard: heard))
        case .transcription: await sync.perform(.switches(transcription: isOn))
        case .openAppReminder:
            guard let minutes = value.number else { return }
            await sync.perform(.switches(openAppAfterMinutes: minutes))
        case .pendantBatteryWarning:
            guard let percent = value.number else { return }
            Settings.shared.alerts.lowBatteryWarning = percent
        case .pendantStorageWarning:
            guard let used = value.number else { return }
            Settings.shared.alerts.storageFullWarning = used
        case .location, .notifications, .microphone, .bluetooth, .appleHealth, .opened: return
        }
    }
}
