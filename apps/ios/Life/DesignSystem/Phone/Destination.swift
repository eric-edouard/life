import SwiftUI

nonisolated enum DestinationCopy {
    static let device = "iPhone"
    static let phone = "phone"
    static let setPasscode = "Set a passcode in Settings, then try again."
    static let updateInstruction: String? = nil
}

extension View {
    func pointerRow(selected: @autoclosure () -> Bool = false) -> Self { self }
}
