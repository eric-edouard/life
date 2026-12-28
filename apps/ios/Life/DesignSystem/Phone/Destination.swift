import SwiftUI

nonisolated enum DestinationCopy {
    static let device = "iPhone"
    static let phone = "phone"
}

extension View {
    func pointerRow(selected: @autoclosure () -> Bool = false) -> Self { self }
}
