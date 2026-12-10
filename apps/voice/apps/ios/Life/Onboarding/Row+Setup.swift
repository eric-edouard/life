import LifeWire
import LifeUI
import SwiftUI

extension Row {
    init(
        access: PhoneAccess, subtitle: String, isFlagged: Bool, isApproved: Bool,
        onToggle: @escaping () -> Void, @ViewBuilder control: () -> Trailing
    ) {
        self.init(
            onDetails: isApproved ? nil : onToggle, title: access.title, icon: access.symbol,
            iconTint: isFlagged ? Palette.flag : Palette.fg, detail: subtitle, trailing: control)
    }
}
