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
            settingsPath.append(SettingsStep(path, zoomFrom: zoomFrom))
        } else {
            open(.settingsPage(path), zoomFrom: zoomFrom)
        }
    }

    /// A place in Settings tapped elsewhere in the app: its page alone over the one shown, so back returns there. Settings
    /// as a sheet stays for a link from outside, and here for a setting no read has placed yet.
    internal func openPage(_ place: SettingsPlace, in view: SettingsView?, zoomFrom: String?) {
        switch place {
        case .phone(let page): openSettings(.phone(page), zoomFrom: zoomFrom)
        case .reconnectNetwork: open(.settings(place))
        case .setting(let key):
            guard let found = SettingsMap.place(of: key, in: view), let page = found.path.last else {
                open(.settings(place))
                return
            }
            if let setting = found.setting.flatMap({ view?.setting($0) }) {
                openSetting(setting, zoomFrom: zoomFrom)
            } else {
                openSettings(page, zoomFrom: zoomFrom)
            }
        }
    }

    /// One setting where it is changed: a sheet when its control is one tap, else its own page.
    func openSetting(_ setting: Setting, zoomFrom: String? = nil) {
        if openAISetting(setting.key, zoomFrom: zoomFrom) { return }
        if setting.key == SettingsMap.customWords {
            open(.pendantSheet(.customWords), zoomFrom: zoomFrom)
        } else if SettingsMap.isSpeakerName(setting.key) {
            open(.pendantSheet(.speakerNames), zoomFrom: zoomFrom)
        } else if let sheet = ComputerPage.cover(of: setting.key) {
            open(sheet, zoomFrom: zoomFrom)
        } else if setting.key == SettingsMap.history {
            open(.privacySheet(.history), zoomFrom: zoomFrom)
        } else if setting.changesInOneTap {
            open(.settingDetail(SettingDetail(title: setting.label, keys: [setting.key])), zoomFrom: zoomFrom)
        } else {
            openSettings(.value(setting.key), zoomFrom: zoomFrom)
        }
    }

    func openSettings(_ found: SettingsFind, in view: SettingsView?, zoomFrom: String? = nil) {
        switch found.target {
        case .path(let path): openSettings(path, zoomFrom: zoomFrom)
        case .computerScreen: open(.computerScreen)
        case .setting(let key):
            guard let view, let setting = view.setting(key), let place = SettingsMap.place(of: key, in: view) else {
                return
            }
            // A setting drawn per network or per source is changed on that page alone.
            if ChatSignal.allCases.contains(where: { $0.settingKey == key }) || SettingsMap.isInPlace(key)
                || key == SettingsMap.transcriber
                || [.computerSleep, .phone(.connection)].contains(place.path.last)
            {
                for (index, step) in place.path.enumerated() {
                    openSettings(step, zoomFrom: index == 0 ? zoomFrom : nil)
                }
            } else {
                openSetting(setting, zoomFrom: zoomFrom)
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
        return named ?? words(value) ?? unsetWords
    }

    /// A calendar, a to-do app or the payment apps by name: their stored parts would say nothing to him.
    private var named: String? {
        switch value {
        case .record(let parts):
            if key == "mail" { return parts["to"]?.text.map { "To \($0)" } }
            if let calendar = parts["calendar"]?.text { return calendar }
            return parts["backend"]?.text.map { $0.prefix(1).uppercased() + $0.dropFirst() }
        case .list(let items):
            let apps = items.compactMap { item -> String? in
                guard case .record(let parts) = item, let currency = parts["currency"]?.text,
                    case .record(let app)? = parts["app"], let name = app["name"]?.text
                else { return nil }
                return "\(name) for \(currency)"
            }
            return apps.isEmpty ? nil : apps.joined(separator: ", ")
        case .null, .bool, .number, .string: return nil
        }
    }
}
