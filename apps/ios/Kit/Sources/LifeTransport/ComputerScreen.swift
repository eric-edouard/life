import Foundation
import LifeWire

/// His computer's screen and his hands on it, over the Mac link alone (`GET /computer-screen`,
/// `POST /computer-screen/input`, `computer-screen-routes.ts`): the frames `life-screen` writes (`ScreenFrame`,
/// apps/mac; `rules.rs`, apps/windows-screen) and the batches the server takes in order (`ScreenBatch`).
public enum ComputerScreen {
    public struct Display: Decodable, Equatable, Sendable, Identifiable {
        public let id: UInt32
        public let name: String
    }

    /// The display shown, those he can switch to, the pictures' size, and whether his hands reach it (Accessibility).
    public struct Screen: Decodable, Equatable, Sendable {
        public let display: UInt32
        public let displays: [Display]
        public let width: Int
        public let height: Int
        public let canControl: Bool
        /// `windows`, whose keys have other names; a Mac says nothing.
        public let system: String?
        /// True on macOS hosts that can create a temporary portrait virtual display.
        public let supportsPhoneScreen: Bool
        /// True while the currently shown display is the temporary phone-shaped virtual display.
        public let isPhoneScreen: Bool
        public var isWindows: Bool { system == "windows" }

        private enum CodingKeys: String, CodingKey {
            case display, displays, width, height, canControl, system, supportsPhoneScreen, isPhoneScreen
        }

        public init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            display = try container.decode(UInt32.self, forKey: .display)
            displays = try container.decode([Display].self, forKey: .displays)
            width = try container.decode(Int.self, forKey: .width)
            height = try container.decode(Int.self, forKey: .height)
            canControl = try container.decode(Bool.self, forKey: .canControl)
            system = try container.decodeIfPresent(String.self, forKey: .system)
            supportsPhoneScreen = try container.decodeIfPresent(Bool.self, forKey: .supportsPhoneScreen) ?? false
            isPhoneScreen = try container.decodeIfPresent(Bool.self, forKey: .isPhoneScreen) ?? false
        }
    }

    /// Portrait logical dimensions sent when requesting a temporary phone-shaped virtual display on Mac.
    public struct PhoneScreen: Encodable, Equatable, Sendable {
        public static let minWidth = 360
        public static let maxWidth = 720
        public static let minHeight = 640
        public static let maxHeight = 1440

        public let width: Int
        public let height: Int

        public init(width: Int, height: Int) {
            self.width = width
            self.height = height
        }

        /// Clamps logical screen dimensions to a safe, even-dimensioned portrait spec matching the phone's aspect ratio.
        public static func clamped(width: Double, height: Double) -> Self {
            let rawW = max(1.0, min(width, height))
            let rawH = max(1.0, max(width, height))
            var w = rawW
            var h = rawH
            let minScale = max(Double(minWidth) / w, Double(minHeight) / h, 1.0)
            w *= minScale
            h *= minScale
            let maxScale = min(Double(maxWidth) / w, Double(maxHeight) / h, 1.0)
            w *= maxScale
            h *= maxScale
            func even(_ value: Double, lo: Int, hi: Int) -> Int {
                let clamped = min(max(Int(value.rounded()), lo), hi)
                return max(lo, clamped / 2 * 2)
            }
            return Self(width: even(w, lo: minWidth, hi: maxWidth), height: even(h, lo: minHeight, hi: maxHeight))
        }
    }

    /// One HEVC picture, whole or a change from the last, as `AVSampleBufferDisplayLayer` takes it.
    public struct Picture: Equatable, Sendable {
        public let seq: UInt32
        public let isKey: Bool
        public let data: Data
    }

    /// Why a view ended, the server's words (`VIEW_ENDS`); one it says later reads as a failure.
    public enum Ending: String, Sendable {
        case another, closed, expired, failed, locked, off, permission, revoked, stopped, unsupported
        case noDisplay = "no-display"
    }

    /// What Settings > Computer asks for: a small JPEG, or why there is none (`off`, `locked`, `permission`…).
    public enum Still: Equatable, Sendable {
        case picture(Data)
        case nothing(Ending)
    }

    public static let clipboardMaxBytes = 64 * 1024
    public static let clipboardMaxPreviewChars = 48

    public enum ClipboardKind: String, Decodable, Equatable, Sendable {
        case empty, image, text
        case tooLarge = "too-large"
    }

    /// Lightweight summary of the computer's clipboard, pushed over the stream or derived from a read.
    public struct ClipboardPreview: Decodable, Equatable, Sendable {
        public let kind: ClipboardKind
        public let preview: String?

        public init(kind: ClipboardKind, preview: String? = nil) {
            self.kind = kind
            self.preview = preview
        }
    }

    /// Full response from `GET /computer-screen/clipboard`.
    public struct ClipboardContent: Decodable, Equatable, Sendable {
        public let kind: ClipboardKind
        public let preview: String?
        public let text: String?

        public init(kind: ClipboardKind, preview: String? = nil, text: String? = nil) {
            self.kind = kind
            self.preview = preview
            self.text = text
        }

        public var summary: ClipboardPreview { ClipboardPreview(kind: kind, preview: preview) }
    }

    /// Request body for `POST /computer-screen/clipboard`.
    public struct ClipboardWrite: Encodable, Equatable, Sendable {
        public let view: String
        public let text: String

        public init(view: String, text: String) {
            self.view = view
            self.text = text
        }
    }

    /// Collapses whitespace into single spaces and truncates for a single-line menu header.
    public static func clipboardPreview(of text: String, maxChars: Int = clipboardMaxPreviewChars) -> String {
        let collapsed = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard collapsed.count > maxChars else { return collapsed }
        return String(collapsed.prefix(maxChars)) + "…"
    }

    public enum Heard: Equatable, Sendable {
        /// The view began, under the id its input names.
        case opened(String)
        /// A browser of Life's is in his hands there: his card can be typed into its page.
        case fillsCard
        case screen(Screen)
        /// The parameter sets every picture after it needs.
        case format([Data])
        case picture(Picture)
        /// Whether Windows keeps his hands from what is in front: an app or prompt run as administrator.
        case outOfReach(Bool)
        /// Summary of the computer's clipboard, pushed when it changes.
        case clipboard(ClipboardPreview)
        /// A non-fatal status/fallback notice from the computer (never ends the view).
        case notice(String)
        case ended(Ending)
    }

    /// Which pictures can be drawn: once one is lost, only a whole one starts it again.
    public struct PictureOrder: Sendable {
        /// `askWhole` is said once: those between are skipped until a whole one comes.
        public enum Step: Sendable { case draw, skip, askWhole }
        private var needsWhole = false

        public init() { /* The first picture is whole. */  }

        /// `wasFlushed`: the decoder just lost what a partial picture builds on.
        public mutating func step(isKey: Bool, wasFlushed: Bool) -> Step {
            if isKey {
                needsWhole = false
                return .draw
            }
            if needsWhole { return .skip }
            guard wasFlushed else { return .draw }
            needsWhole = true
            return .askWhole
        }

        /// The picture it said to draw could not be.
        public mutating func lost() { needsWhole = true }
    }

    /// Frames from bytes as they arrive: a length (4 bytes, big endian), a kind and a content.
    public struct Parser: Sendable {
        /// Past the server's own cap on one frame: no frame of Life's.
        static let longest = 8 * 1024 * 1024
        private var bytes = Data()

        public init() { /* Starts between two frames. */  }

        public mutating func take(_ data: Data) throws -> [Heard] {
            bytes.append(data)
            var heard: [Heard] = []
            while bytes.count >= 4 {
                let length = Int(Self.number(bytes))
                guard (1...Self.longest).contains(length) else { throw MCPError.failed("Not a frame of the screen.") }
                guard bytes.count >= 4 + length else { break }
                let frame = bytes.dropFirst(4).prefix(length)
                if let one = try Self.heard(frame.first, Data(frame.dropFirst())) { heard.append(one) }
                bytes = Data(bytes.dropFirst(4 + length))
            }
            return heard
        }

        private struct Format: Decodable { let sets: [Data] }
        private struct Ended: Decodable { let why: String }
        private struct Reach: Decodable { let isOutOfReach: Bool }
        private struct Notice: Decodable { let message: String }

        /// A kind of a later Life is skipped.
        private static func heard(_ kind: UInt8?, _ content: Data) throws -> Heard? {
            let json = JSONDecoder()
            switch kind {
            case 1: return .screen(try json.decode(Screen.self, from: content))
            case 2: return .format(try json.decode(Format.self, from: content).sets)
            case 3, 4:
                guard content.count > 4 else { return nil }
                return .picture(
                    Picture(seq: number(content), isKey: kind == 3, data: Data(content.dropFirst(4))))
            case 5: return .ended(Ending(rawValue: try json.decode(Ended.self, from: content).why) ?? .failed)
            case 6: return .outOfReach(try json.decode(Reach.self, from: content).isOutOfReach)
            case 8: return .clipboard(try json.decode(ClipboardPreview.self, from: content))
            case 10: return .notice(try json.decode(Notice.self, from: content).message)
            default: return nil
            }
        }

        private static func number(_ data: Data) -> UInt32 { data.prefix(4).reduce(0) { $0 << 8 | UInt32($1) } }
    }

    public enum Button: String, Encodable, Sendable { case left, right }
    public enum Modifier: String, Encodable, Sendable, CaseIterable { case command, control, option, shift }

    /// One thing his hand did, its place in fractions of the display.
    public struct Input: Encodable, Equatable, Sendable {
        enum Kind: String, Encodable { case button, key, move, scroll, text }
        let kind: Kind
        var x: Double?
        var y: Double?
        var button: Button?
        var isDown: Bool?
        var clicks: Int?
        var dx: Int?
        var dy: Int?
        var text: String?
        var key: String?
        var modifiers: [Modifier]?

        public static func move(_ x: Double, _ y: Double) -> Self { .init(kind: .move, x: x, y: y) }
        public static func button(
            _ button: Button, isDown: Bool, clicks: Int = 1, _ x: Double, _ y: Double, _ modifiers: [Modifier] = []
        ) -> Self {
            .init(
                kind: .button, x: x, y: y, button: button, isDown: isDown, clicks: clicks,
                modifiers: modifiers.isEmpty ? nil : modifiers)
        }
        public static func scroll(_ dx: Int, _ dy: Int, _ x: Double, _ y: Double) -> Self {
            .init(kind: .scroll, x: x, y: y, dx: dx, dy: dy)
        }
        public static func text(_ text: String) -> Self { .init(kind: .text, text: text) }
        /// A named key (`return`, `escape`, `left`…) or one character, held with `modifiers`.
        public static func key(_ key: String, _ modifiers: [Modifier] = []) -> Self {
            .init(kind: .key, key: key, modifiers: modifiers.isEmpty ? nil : modifiers)
        }

        /// Words with modifiers held: a shortcut when they are one key the server takes (one UTF-16 unit), else nil.
        static func shortcut(_ text: String, _ modifiers: [Modifier]) -> Self? {
            let key = text.lowercased()
            return modifiers.isEmpty || key.utf16.count != 1 ? nil : .key(key, modifiers)
        }

        private static let farthest = 4000

        /// This and `next` as one, when only where they end matters: two moves, two turns of one scroll.
        func joined(by next: Self) -> Self? {
            guard kind == next.kind else { return nil }
            switch kind {
            case .move: return next
            case .scroll:
                let (dx, dy) = ((dx ?? 0) + (next.dx ?? 0), (dy ?? 0) + (next.dy ?? 0))
                guard max(abs(dx), abs(dy)) <= Self.farthest else { return nil }
                return .init(kind: .scroll, x: next.x, y: next.y, dx: dx, dy: dy)
            default: return nil
            }
        }
    }

    /// One numbered call of a view: Life acts on each number once and in order, so a lost answer is asked again as is.
    public struct Batch: Encodable, Equatable, Sendable {
        let view: String
        let batch: Int
        /// The newest picture drawn: what is still on its way is Life's measure of the link.
        var ack: UInt32?
        /// The display `inputs` were made on.
        var display: UInt32?
        var showDisplay: UInt32?
        var phoneScreen: PhoneScreen?
        var refresh: Bool?
        var end: Bool?
        var inputs: [Input]?
    }
}
