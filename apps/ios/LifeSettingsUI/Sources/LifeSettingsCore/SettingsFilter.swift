import Foundation
import LifeWire

/// Which settings a surface displays.
public enum SettingsScope: Sendable {
    /// Every setting returned by Life.
    case all
    /// Universal settings (e.g. macOS): excludes phone-local, pendant-only, and iPhone-unlock keys.
    case universal
}

/// Pure filtering and grouping helpers over `SettingsView`.
public enum SettingsFilter {
    private static let unlockFromPhoneKey = "host.unlockFromPhone"

    /// Whether a single setting is visible in `scope`.
    public static func includes(_ setting: Setting, in scope: SettingsScope) -> Bool {
        switch scope {
        case .all:
            return true
        case .universal:
            if setting.key.hasPrefix("phone.") { return false }
            if setting.needs == "pendant" { return false }
            if setting.key == unlockFromPhoneKey { return false }
            return true
        }
    }

    /// All settings in `view` visible for `scope`, preserving backend order.
    public static func visibleSettings(in view: SettingsView, scope: SettingsScope) -> [Setting] {
        view.settings.filter { includes($0, in: scope) }
    }

    /// Visible sections in `view.sections` order, dropping any section with zero visible settings.
    public static func sections(
        in view: SettingsView,
        scope: SettingsScope,
        excludeDeveloper: Bool = true
    ) -> [(section: SettingsView.Section, settings: [Setting])] {
        let visible = visibleSettings(in: view, scope: scope).filter {
            !excludeDeveloper || !$0.rules.contains(.developer)
        }
        let grouped = Dictionary(grouping: visible, by: \.section)
        return view.sections.compactMap { section in
            guard let items = grouped[section.id], !items.isEmpty else { return nil }
            return (section: section, settings: items)
        }
    }

    /// Visible settings whose value differs from the default.
    public static func changedSettings(in view: SettingsView, scope: SettingsScope) -> [Setting] {
        visibleSettings(in: view, scope: scope).filter(\.isChanged)
    }

    /// Visible developer-only settings.
    public static func developerSettings(in view: SettingsView, scope: SettingsScope) -> [Setting] {
        visibleSettings(in: view, scope: scope).filter { $0.rules.contains(.developer) }
    }

    /// Visible settings whose names, caption or "i" hold `query`.
    public static func search(_ query: String, in view: SettingsView, scope: SettingsScope) -> [Setting] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        return visibleSettings(in: view, scope: scope).filter {
            $0.searchedNames.contains { $0.localizedCaseInsensitiveContains(trimmed) }
        }
    }
}
