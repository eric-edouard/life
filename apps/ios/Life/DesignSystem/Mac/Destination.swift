import SwiftUI

nonisolated enum DestinationCopy {
    static let device = "device"
}

extension View {
    func pointerRow() -> some View { hoverEffect(.highlight) }
}
