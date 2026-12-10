import LifeConnector
import LifeUI
import SwiftUI

/// A settings note uses one quiet treatment, both inside a block and between blocks.
struct SettingsNote: View {
    let text: String
    var body: some View {
        Text(text).font(.line).foregroundStyle(Palette.muted).frame(maxWidth: .infinity, alignment: .leading)
    }
}
