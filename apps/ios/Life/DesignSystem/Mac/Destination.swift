import LifeUI
import SwiftUI

nonisolated enum DestinationCopy {
    static let device = "device"
    static let phone = device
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
