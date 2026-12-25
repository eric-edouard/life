import SwiftUI

/// Color tokens for shared settings views. Defaults strictly to semantic SwiftUI colors; host apps inject their
/// brand palette via `.environment(\.settingsTheme, ...)`.
public struct SettingsTheme: Sendable {
    public var bg: Color
    public var fg: Color
    public var tile: Color
    public var muted: Color
    public var flag: Color
    public var ok: Color
    public var tint: Color
    public var on: Color

    public init(
        bg: Color = .clear,
        fg: Color = .primary,
        tile: Color = .secondary.opacity(0.12),
        muted: Color = .secondary,
        flag: Color = .red,
        ok: Color = .green,
        tint: Color = .primary.opacity(0.08),
        on: Color = .accentColor
    ) {
        self.bg = bg
        self.fg = fg
        self.tile = tile
        self.muted = muted
        self.flag = flag
        self.ok = ok
        self.tint = tint
        self.on = on
    }

    public static let `default` = SettingsTheme()
}

private struct SettingsThemeKey: EnvironmentKey {
    static let defaultValue = SettingsTheme.default
}

extension EnvironmentValues {
    public var settingsTheme: SettingsTheme {
        get { self[SettingsThemeKey.self] }
        set { self[SettingsThemeKey.self] = newValue }
    }
}
