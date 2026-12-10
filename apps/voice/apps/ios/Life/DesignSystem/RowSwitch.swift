import LifeConnector
import LifeUI
import SwiftUI

/// A row's switch: the system's, tinted `fg` (a cream track when on in dark: cream marks a chosen value, owner 26 Nov),
/// its white knob on the system's grey when off, so off reads as off and still tappable (UI review, 9 Dec). Never the
/// system's green: green means it worked (`ok`), and only the tick says so.
struct RowSwitch: View {
    let title: String
    let isOn: Bool
    let set: (Bool) -> Void

    var body: some View {
        Toggle(title, isOn: Binding(get: { isOn }, set: set)).labelsHidden().tint(Palette.fg)
    }
}
