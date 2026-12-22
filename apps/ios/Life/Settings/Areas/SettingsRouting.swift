import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// A sheet over a Settings page: one setting, or a few read as one.
struct SettingDetail {
    let title: String
    var lead: String?
    let keys: [String]
}

extension OutsideThreadDoor {
    /// Opens a Settings page over the one shown: pushed on the tab's stack, or inside Settings' own when a link opened
    /// it as a sheet.
    func openSettings(_ path: SettingsPath, zoomFrom: String? = nil) {
        if modals.contains(where: { $0.what.modalNavigation == .settings }) {
            settingsPath.append(path)
        } else {
            open(.settingsPage(path), zoomFrom: zoomFrom)
        }
    }

    /// For the pages that push by appending to a path.
    var settingsPushes: Binding<[SettingsPath]> {
        Binding(get: { [] }, set: { [weak self] pages in pages.forEach { self?.openSettings($0) } })
    }

    /// One setting where it is changed: a sheet when its control is one tap, else its own page.
    func openSetting(_ setting: Setting) {
        if openAISetting(setting.key) { return }
        if let sheet = ComputerPage.sheet(of: setting.key) {
            open(sheet)
        } else if setting.changesInOneTap {
            open(.settingDetail(SettingDetail(title: setting.label, keys: [setting.key])))
        } else {
            openSettings(.value(setting.key))
        }
    }

    func openSettings(_ found: SettingsFind, in view: SettingsView?) {
        switch found.target {
        case .path(let path): openSettings(path)
        case .setting(let key):
            guard let view, let setting = view.setting(key), let place = SettingsMap.place(of: key, in: view) else {
                return
            }
            // A setting drawn per network or per source is changed on that page alone.
            if ChatSignal.allCases.contains(where: { $0.settingKey == key }) || SettingsMap.isInPlace(key)
                || key == SettingsMap.transcriber
                || [.computerSleep, .phone(.connection)].contains(place.path.last)
            {
                place.path.forEach { openSettings($0) }
            } else {
                openSetting(setting)
            }
        }
    }
}

extension Setting {
    var changesInOneTap: Bool {
        if menuChoices != nil { return true }
        return switch control {
        case .pills, .switch, .stepper: true
        case .number, .text, .date, .list, .multi, .page, .unknown: false
        }
    }

    /// What it is now, in a row's second line.
    var now: String {
        if isUnavailable { return "Unknown" }
        if let picked = AISelection(value) { return picked.words(in: choices ?? []) }
        // A map's keys and parts say nothing to him: how many it holds does.
        if case .record(let parts) = value, case .map = editor, !parts.isEmpty { return "\(parts.count) set" }
        return words(value) ?? SettingRow.notSet
    }
}
