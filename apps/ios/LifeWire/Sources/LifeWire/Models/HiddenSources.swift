import Wire

extension SettingsView {
    /// The sources he hid from memory, by name.
    public var hiddenSources: [String] { HiddenSources.of(setting(HiddenSources.key)?.value) }
}

/// The sources he hid from memory (`memory.hiddenSources`, Your data's Hide from memory): Life keeps reading and
/// archiving them, and memory's reads leave them out. The one setting key Your data names, since its rows are sources,
/// not settings.
public enum HiddenSources {
    public static let key = "memory.hiddenSources"

    /// The sources hidden now, by name, from the setting's value.
    public static func of(_ value: SettingValue?) -> [String] {
        guard case .list(let items) = value else { return [] }
        return items.compactMap { if case .string(let s) = $0 { s } else { nil } }
    }
}
