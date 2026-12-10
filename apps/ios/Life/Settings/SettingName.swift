import LifeWire
import LifeUI
import SwiftUI

struct SettingName: View {
    let title: String
    var info: Setting.Info?
    var showInfo: (Setting.Info) -> Void = { _ in }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
            Text(title).font(.rowTitle).foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
            if let info { InfoButton { showInfo(info) } }
        }
    }
}
