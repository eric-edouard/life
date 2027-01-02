import SwiftUI

nonisolated enum DestinationCopy {
    static let device = "iPhone"
    static let phone = "phone"
    static let setPasscode = "Set a passcode in Settings, then try again."
    static let permissionsHolder = "your iPhone"
    static let openSettings = "Open phone settings"
    static let settings = "iPhone Settings"
    static let microphoneOff = "The microphone is off for Life in your iPhone’s settings."
    static let allowMicrophone: String? = nil
    static let photosOff = "Life can’t add to Photos"
    static let systemDidNotAsk = "iOS didn’t ask. Try again, or allow it in iOS Settings."
    static let updateInstruction: String? = nil
}

extension View {
    func pointerRow(selected: @autoclosure () -> Bool = false) -> Self { self }
}
