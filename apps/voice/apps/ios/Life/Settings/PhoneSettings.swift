import LifeConnector
import LifeUI
import OwnerSettings
import ServerAPI
import SwiftUI

/// A setting Life changed on his words, from the answer to his ask (`MainSessionAct`, `PHONE_SETTINGS` on the server): kept
/// where his settings block's own rows keep it, never noted back to Life (it knows). Face ID before Send turns off only
/// after his Face ID, as a send asks it; on, at once.
@MainActor enum PhoneSettings {
    static func apply(_ act: MainSessionAct, sync: SyncStore, life: LifeStore) {
        switch act {
        case .aura(let aura): AuraPreview.shared.keep(aura)
        case .setting(let key, let value): Task { await set(key, value, sync: sync, life: life) }
        default: break
        }
    }

    /// His Face ID before Send switch, from his settings or his words: off only after his Face ID (`proveOwner`), on at
    /// once; false when it was not changed.
    static func setFaceIDBeforeSend(_ isOn: Bool, life: LifeStore) async -> Bool {
        if !isOn, await !life.proveOwner("Turn off Face ID before Send") { return false }
        AppGroup.defaults.set(isOn, forKey: AppGroup.Key.asksFaceIDToSend)
        return true
    }

    private static func set(_ key: PhoneChange.Key, _ value: PhoneChange.Value, sync: SyncStore, life: LifeStore) async
    {
        let isOn = value == .on
        switch key {
        case .appearance:
            guard let appearance = Appearance.allCases.first(where: { $0.change == value }) else { return }
            UserDefaults.standard.set(appearance.rawValue, forKey: Appearance.key)
        case .faceIDBeforeSend: _ = await setFaceIDBeforeSend(isOn, life: life)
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
            Settings.shared.alerts.lowBatteryWarning = percent
        case .pendantStorageWarning:
            guard let used = value.number else { return }
            Settings.shared.alerts.storageFullWarning = used
        case .threadLayout, .location, .notifications, .microphone, .bluetooth, .appleHealth, .opened: return
        }
    }
}
