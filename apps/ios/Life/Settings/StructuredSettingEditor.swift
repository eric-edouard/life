import LifeSettingsUI
import LifeUI
import LifeWire
import SwiftUI

/// Fields from Life's schema, editing one draft. Only its parent's Save writes the whole value.
struct StructuredSettingEditor: View {
    let editor: SettingEditor
    @Binding var value: SettingValue

    var body: some View {
        SharedStructuredSettingEditor(editor: editor, value: $value)
            .environment(
                \.settingsTheme,
                SettingsTheme(
                    bg: Palette.bg,
                    fg: Palette.fg,
                    tile: Palette.tile,
                    muted: Palette.muted,
                    flag: Palette.flag,
                    ok: Palette.ok,
                    tint: Palette.wash,
                    on: Palette.switchOn
                ))
    }
}
