import CoreGraphics
import Foundation

/// One line of `life-screen`'s input: what his phone sent in one batch, already checked, numbered and put in order by the
/// host (`ScreenBatch`, `host/http/computer-screen.ts`), or the host's own word of how the phone is reached.
public struct ScreenLine: Decodable, Sendable {
    public let ack: UInt32?
    public let refresh: Bool?
    public let showDisplay: UInt32?
    public let phoneScreen: ScreenPhoneDisplay.Spec?
    public let display: UInt32?
    public let inputs: [ScreenInput]?
    /// The server's own, never the phone's: whether the phone reaches this computer with nothing in between.
    public let isDirect: Bool?
}

public enum ScreenButton: String, Decodable, CaseIterable, Sendable { case left, right }
public enum ScreenModifier: String, Decodable, Sendable { case command, control, option, shift }

/// One thing his hand did, its place in fractions of the display.
public struct ScreenInput: Decodable, Sendable {
    enum Kind: String, Decodable, Sendable { case button, key, move, scroll, text }
    let kind: Kind
    var x: Double?
    var y: Double?
    var button: ScreenButton?
    var isDown: Bool?
    var clicks: Int?
    var dx: Int?
    var dy: Int?
    var text: String?
    var key: String?
    var modifiers: [ScreenModifier]?
}

/// What is done to the computer for it.
public enum ScreenAct: Equatable, Sendable {
    case moved(CGPoint)
    case dragged(ScreenButton, CGPoint)
    case button(ScreenButton, isDown: Bool, CGPoint, clicks: Int, [ScreenModifier])
    case scrolled(dx: Int, dy: Int)
    case typed(String)
    /// Pressed and let go in one act: no key is ever left down.
    case pressed(String, [ScreenModifier])
}

/// His hand on the computer: where it is and the buttons it holds, so all of them are let go when the view ends.
public struct ScreenHand: Sendable {
    private var held: [ScreenButton] = []
    private var place = CGPoint.zero

    public init() { /* It holds nothing yet. */  }

    /// `input` on the display at `bounds` (global points). A button already down, or let go twice, does nothing.
    public mutating func acts(_ input: ScreenInput, on bounds: CGRect) -> [ScreenAct] {
        if let x = input.x, let y = input.y {
            // Inside by a hair: the far edge belongs to the next display.
            place = CGPoint(
                x: bounds.minX + min(max(x, 0) * bounds.width, bounds.width - 1),
                y: bounds.minY + min(max(y, 0) * bounds.height, bounds.height - 1))
        }
        switch input.kind {
        case .move: return [move]
        case .button:
            guard let button = input.button, let isDown = input.isDown, held.contains(button) != isDown else {
                return []
            }
            let before = move
            if isDown { held.append(button) } else { held.removeAll { $0 == button } }
            return [
                before,
                .button(button, isDown: isDown, place, clicks: input.clicks ?? 1, input.modifiers ?? []),
            ]
        case .scroll: return [move, .scrolled(dx: input.dx ?? 0, dy: input.dy ?? 0)]
        case .text: return input.text.map { [.typed($0)] } ?? []
        case .key: return input.key.map { [.pressed($0, input.modifiers ?? [])] } ?? []
        }
    }

    /// Lets go of everything held.
    public mutating func letGo() -> [ScreenAct] {
        defer { held = [] }
        return held.map { .button($0, isDown: false, place, clicks: 1, []) }
    }

    private var move: ScreenAct { held.first.map { .dragged($0, place) } ?? .moved(place) }
}
