import SwiftUI

nonisolated enum DestinationCopy {
    static let device = "iPhone"
    static let phone = "phone"
    static let updateInstruction: String? = nil
}

extension View {
    func pointerRow(selected: @autoclosure () -> Bool = false) -> Self { self }
}
