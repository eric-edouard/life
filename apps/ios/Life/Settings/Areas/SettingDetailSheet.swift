import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// One setting, or a few read as one, changed in place over the page that lists them.
struct SettingDetailSheet: View {
    let detail: SettingDetail
    let close: () -> Void
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let settings = detail.keys.compactMap { settingsRead.value?.setting($0) }
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let lead = detail.lead ?? (settings.count == 1 ? settings.first?.info?.effect : nil) {
                Text(lead).font(.titleLight).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(alignment: .leading, spacing: settings.count > 1 ? Metrics.Spacing.s : Metrics.Spacing.zero) {
                ForEach(settings) { setting in
                    LiveSettingRow(
                        setting: setting, look: settings.count == 1 ? .alone : .line
                    ) {
                        close()
                        door.openSettings(.value(setting.key), zoom: .system)
                    }
                }
            }
            if settings.isEmpty { ReadWait(state: settingsRead[""]) }
        }
        .sheetScroll { SheetHeader(title: detail.title, close: close) }
        .fittedSheet()
    }
}
