import LifeUI
import SwiftUI

nonisolated enum DestinationCopy {
    static let device = "Mac"
    static let phone = device
    static let setPasscode = "Set a password for your Mac user in System Settings, then try again."
    static let updateInstruction: String? =
        "Choose Check for Updates… or Update available… from Life’s menu bar icon."
}

extension View {
    func pointerRow(selected: Bool = false) -> some View {
        background {
            if selected {
                RoundedRectangle(cornerRadius: Metrics.Radius.block, style: .continuous)
                    .fill(Palette.tint)
                    .padding(.horizontal, -Metrics.Spacing.s)
            }
        }
        .hoverEffect(.highlight)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
