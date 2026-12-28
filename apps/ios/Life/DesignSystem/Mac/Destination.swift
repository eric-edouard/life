import LifeUI
import SwiftUI

nonisolated enum DestinationCopy {
    static let device = "device"
    static let phone = device
}

extension View {
    func pointerRow(selected: Bool = false) -> some View {
        background(selected ? Palette.tint : .clear, in: .rect(cornerRadius: 12))
            .hoverEffect(.highlight)
    }
}
