import Foundation

/// What `life-screen` writes: frames of a length (4 bytes, big endian, of what follows), a kind (1 byte) and a content.
/// The host passes them to the phone as they came (`host/http/computer-screen.ts`; the phone's `ComputerScreen`).
public enum ScreenFrame {
    /// Why the helper ends the view itself; the host has more reasons of its own (`VIEW_ENDS`).
    public enum End: String, Encodable, Sendable {
        case closed, failed, locked, permission, stopped
        case noDisplay = "no-display"
    }

    /// The display shown, those he can switch to, and whether his hands reach it (Accessibility).
    public struct Screen: Encodable, Equatable, Sendable {
        public struct Display: Encodable, Equatable, Sendable {
            let id: UInt32
            let name: String

            public init(id: UInt32, name: String) { (self.id, self.name) = (id, name) }
        }
        let canControl: Bool
        let display: UInt32
        let displays: [Display]
        public let height: Int
        let isPhoneScreen: Bool
        let supportsPhoneScreen: Bool
        public let width: Int

        public init(
            display: UInt32, displays: [Display], width: Int, height: Int, canControl: Bool,
            supportsPhoneScreen: Bool = true, isPhoneScreen: Bool = false
        ) {
            (self.display, self.displays, self.canControl) = (display, displays, canControl)
            (self.width, self.height) = (width, height)
            (self.supportsPhoneScreen, self.isPhoneScreen) = (supportsPhoneScreen, isPhoneScreen)
        }
    }

    private struct Format: Encodable { let sets: [Data] }
    private struct Ended: Encodable { let why: End }
    private struct Notice: Encodable { let message: String }

    public static func screen(_ screen: Screen) -> Data { json(1, screen) }
    /// The HEVC parameter sets every picture after it needs.
    public static func format(_ sets: [Data]) -> Data { json(2, Format(sets: sets)) }
    public static func end(_ why: End) -> Data { json(5, Ended(why: why)) }
    /// One HEVC picture, whole or a change from the last, numbered for its acknowledgement.
    public static func picture(_ seq: UInt32, isKey: Bool, _ data: Data) -> Data {
        frame(isKey ? 3 : 4, bigEndian(seq) + data)
    }

    /// `still`'s one answer, when there is a picture: a small JPEG.
    public static func still(_ jpeg: Data) -> Data { frame(7, jpeg) }

    /// The computer's clipboard summary, sent when it changes during a view.
    public static func clipboard(_ preview: ScreenClipboard.Preview) -> Data { json(8, preview) }

    /// A non-fatal status/fallback notice for the phone (never ends the view).
    public static func notice(_ message: String) -> Data { json(10, Notice(message: message)) }

    private static func json(_ kind: UInt8, _ value: some Encodable) -> Data {
        // Strings, numbers and base64: nothing here fails to encode.
        frame(kind, (try? JSONEncoder().encode(value)) ?? Data())
    }
    private static func frame(_ kind: UInt8, _ content: Data) -> Data {
        bigEndian(UInt32(content.count + 1)) + [kind] + content
    }
    private static func bigEndian(_ value: UInt32) -> Data { withUnsafeBytes(of: value.bigEndian) { Data($0) } }

    /// A display's pixels fitted in the pictures' longest side, both even as HEVC takes them.
    public static func fitted(width: Int, height: Int, longest: Int = 1920) -> (width: Int, height: Int) {
        let scale = min(1, Double(longest) / Double(max(width, height, 1)))
        func even(_ side: Int) -> Int { max(2, Int(Double(side) * scale) / 2 * 2) }
        return (even(width), even(height))
    }
}
