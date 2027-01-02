import Foundation
import LifeWire
import MacLink
import Observation
import Wire

/// One shared transport model and pure state machine for every moment the owner acts directly in a browser of Life's on
/// his computer (`POST /browser-turn` and `POST /browser-turn/card`): sign-in CAPTCHAs, public page CAPTCHAs, and
/// full-screen handed-over pages (checkout, 3-D Secure bank checks, works while the computer is locked).
public enum BrowserTurn {
    /// Allowed non-text keys for `scope: "page"` turns.
    public enum Key: String, Encodable, Sendable, Equatable {
        case arrowDown = "ArrowDown"
        case arrowLeft = "ArrowLeft"
        case arrowRight = "ArrowRight"
        case arrowUp = "ArrowUp"
        case backspace = "Backspace"
        case delete = "Delete"
        case end = "End"
        case enter = "Enter"
        case escape = "Escape"
        case home = "Home"
        case space = "Space"
        case tab = "Tab"
    }

    /// Requested mobile viewport size in logical CSS points (`scope: "page"`).
    public struct Viewport: Encodable, Sendable, Equatable {
        public let width: Int
        public let height: Int

        /// The room a page has on this screen, kept within what his computer takes.
        public init(width: Double, height: Double) {
            self.width = Int(min(max(width, 280), 800).rounded())
            self.height = Int(min(max(height, 320), 1600).rounded())
        }
    }

    /// Bounding rectangle in viewport CSS points.
    public struct Rect: Decodable, Sendable, Equatable {
        public let x: Double
        public let y: Double
        public let width: Double
        public let height: Double

        public init(x: Double, y: Double, width: Double, height: Double) {
            (self.x, self.y, self.width, self.height) = (x, y, width, height)
        }
    }

    /// Open headless JS dialog (`alert`, `confirm`, `prompt`, `beforeunload`).
    public struct Dialog: Decodable, Sendable, Equatable {
        public let type: String
        public let message: String
        public let defaultPrompt: String?

        public init(type: String, message: String, defaultPrompt: String? = nil) {
            (self.type, self.message, self.defaultPrompt) = (type, message, defaultPrompt)
        }
    }

    /// One option inside a focused `<select>` element.
    public struct SelectOption: Decodable, Sendable, Equatable, Identifiable {
        public let index: Int
        public let label: String
        public let isSelected: Bool
        public let isDisabled: Bool
        public var id: Int { index }

        public init(index: Int, label: String, isSelected: Bool, isDisabled: Bool) {
            (self.index, self.label, self.isSelected, self.isDisabled) = (index, label, isSelected, isDisabled)
        }
    }

    /// Focused `<select>` details for a native picker sheet/popover.
    public struct Select: Decodable, Sendable, Equatable {
        public let label: String
        public let options: [SelectOption]
        public let rect: Rect

        public init(label: String, options: [SelectOption], rect: Rect) {
            (self.label, self.options, self.rect) = (label, options, rect)
        }
    }

    /// Focused text input details for raising the matching keyboard without a Type button.
    public struct FocusedField: Decodable, Sendable, Equatable {
        public enum InputType: String, UnknownTolerant, Sendable {
            case email, number, oneTimeCode, password, tel, text
            case unknown
        }

        public let inputType: InputType
        public let rect: Rect

        public init(inputType: InputType, rect: Rect) {
            (self.inputType, self.rect) = (inputType, rect)
        }
    }

    /// One action the owner sends to `POST /browser-turn`.
    public enum Action: Encodable, Sendable, Equatable {
        case press(generation: String, x: Double, y: Double)
        case drag(generation: String, fromX: Double, fromY: Double, toX: Double, toY: Double)
        case scroll(generation: String, x: Double, y: Double, dx: Double, dy: Double)
        case text(generation: String, text: String)
        case key(generation: String, key: Key)
        case select(generation: String, index: Int)
        case dialog(generation: String, accept: Bool, promptText: String? = nil)
        case back(generation: String)
        case closeTab(generation: String)

        public var generation: String {
            switch self {
            case .press(let g, _, _),
                .drag(let g, _, _, _, _),
                .scroll(let g, _, _, _, _),
                .text(let g, _),
                .key(let g, _),
                .select(let g, _),
                .dialog(let g, _, _),
                .back(let g),
                .closeTab(let g):
                g
            }
        }

        /// What to say when it never reached the page; a scroll says nothing, as the page under his finger shows it.
        var notLanded: String? {
            switch self {
            case .press: "That tap didn’t land. Tap again."
            case .drag: "That drag didn’t land. Try again."
            case .scroll: nil
            case .text, .key, .select, .dialog, .back, .closeTab: "That didn’t go through. Try again."
            }
        }

        private enum CodingKeys: String, CodingKey {
            case kind, generation, x, y, fromX, fromY, toX, toY, dx, dy, text, key, index, accept, promptText
        }

        public func encode(to encoder: any Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            switch self {
            case .press(let g, let x, let y):
                try c.encode("press", forKey: .kind)
                try c.encode(g, forKey: .generation)
                try c.encode(x, forKey: .x)
                try c.encode(y, forKey: .y)
            case .drag(let g, let fromX, let fromY, let toX, let toY):
                try c.encode("drag", forKey: .kind)
                try c.encode(g, forKey: .generation)
                try c.encode(fromX, forKey: .fromX)
                try c.encode(fromY, forKey: .fromY)
                try c.encode(toX, forKey: .toX)
                try c.encode(toY, forKey: .toY)
            case .scroll(let g, let x, let y, let dx, let dy):
                try c.encode("scroll", forKey: .kind)
                try c.encode(g, forKey: .generation)
                try c.encode(x, forKey: .x)
                try c.encode(y, forKey: .y)
                try c.encode(dx, forKey: .dx)
                try c.encode(dy, forKey: .dy)
            case .text(let g, let text):
                try c.encode("text", forKey: .kind)
                try c.encode(g, forKey: .generation)
                try c.encode(text, forKey: .text)
            case .key(let g, let key):
                try c.encode("key", forKey: .kind)
                try c.encode(g, forKey: .generation)
                try c.encode(key, forKey: .key)
            case .select(let g, let index):
                try c.encode("select", forKey: .kind)
                try c.encode(g, forKey: .generation)
                try c.encode(index, forKey: .index)
            case .dialog(let g, let accept, let promptText):
                try c.encode("dialog", forKey: .kind)
                try c.encode(g, forKey: .generation)
                try c.encode(accept, forKey: .accept)
                try c.encodeIfPresent(promptText, forKey: .promptText)
            case .back(let g):
                try c.encode("back", forKey: .kind)
                try c.encode(g, forKey: .generation)
            case .closeTab(let g):
                try c.encode("closeTab", forKey: .kind)
                try c.encode(g, forKey: .generation)
            }
        }
    }

    /// One poll or action sent to `POST /browser-turn`.
    public struct LookRequest: Encodable, Sendable {
        public let ref: String
        public let cardVersion: String
        public let action: Action?
        public let viewport: Viewport?

        public init(ref: String, cardVersion: String, action: Action? = nil, viewport: Viewport? = nil) {
            (self.ref, self.cardVersion, self.action, self.viewport) = (ref, cardVersion, action, viewport)
        }

        /// Whether it is given up for what he just did: only ever a look that reads, as his computer may already have
        /// carried out one with an action.
        public func givesWay(to actions: [Action]) -> Bool { action == nil && !actions.isEmpty }
    }

    /// The current browser picture as his computer shows it: JPEG bytes (none on a stream's state, whose pictures come
    /// apart) and live page metadata. In memory alone.
    public struct View: Decodable, Sendable, Equatable {
        public let generation: String
        public let width: Double
        public let height: Double
        public let picture: Data?
        public let url: String?
        public let host: String?
        public let isSecure: Bool?
        public let canGoBack: Bool?
        public let isPopup: Bool?
        public let canFillCard: Bool?
        public let dialog: Dialog?
        public let select: Select?
        public let focusedField: FocusedField?

        public init(
            generation: String, width: Double, height: Double, picture: Data? = nil,
            url: String? = nil, host: String? = nil, isSecure: Bool? = nil,
            canGoBack: Bool? = nil, isPopup: Bool? = nil, canFillCard: Bool? = nil,
            dialog: Dialog? = nil, select: Select? = nil, focusedField: FocusedField? = nil
        ) {
            self.generation = generation
            self.width = width
            self.height = height
            self.picture = picture
            self.url = url
            self.host = host
            self.isSecure = isSecure
            self.canGoBack = canGoBack
            self.isPopup = isPopup
            self.canFillCard = canFillCard
            self.dialog = dialog
            self.select = select
            self.focusedField = focusedField
        }
    }

    /// What the turn came to on `POST /browser-turn`.
    public enum Outcome: String, UnknownTolerant, Sendable {
        case waiting, solved, signedIn, codeNeeded, approvalNeeded, failed, closed, timedOut
        case unknown
    }

    /// What became of the look's action on his computer: the picture changed before it came (`stale`), or nothing of
    /// the CAPTCHA was there (`missed`).
    public enum Applied: String, UnknownTolerant, Sendable {
        case sent, stale, missed
        case unknown
    }

    /// The host's reply to a `LookRequest`: outcome, plain reason, and the latest view while waiting.
    public struct Answer: Decodable, Sendable, Equatable {
        public let outcome: Outcome
        public let why: String
        public let view: View?
        public let approval: SiteSignIn.Approval?
        public let onePasswordOtp: SiteSignIn.OnePasswordOtp?
        /// Nil for a look that only reads, and from an older host.
        public let applied: Applied?

        public init(
            outcome: Outcome, why: String, view: View? = nil, approval: SiteSignIn.Approval? = nil,
            onePasswordOtp: SiteSignIn.OnePasswordOtp? = nil, applied: Applied? = nil
        ) {
            self.approval = approval
            self.onePasswordOtp = onePasswordOtp
            (self.outcome, self.why, self.view, self.applied) = (outcome, why, view, applied)
        }
    }

    /// One part of his payment card, as `POST /browser-turn/card` takes it. `description` never shows its value.
    public struct CardPart: Encodable, Equatable, Sendable, CustomStringConvertible {
        public enum Kind: String, Encodable, Sendable { case number, expiry, code, holder }
        public let part: Kind
        let value: String
        public var description: String { "CardPart(\(part.rawValue))" }

        public init(part: Kind, value: String) {
            (self.part, self.value) = (part, value)
        }
    }

    /// Request body for `POST /browser-turn/card`.
    public struct CardWrite: Encodable, Equatable, Sendable {
        public let ref: String
        public let cardVersion: String
        public let parts: [CardPart]
        public let isTapped: Bool?

        public init(ref: String, cardVersion: String, parts: [CardPart], isTapped: Bool? = nil) {
            (self.ref, self.cardVersion, self.parts, self.isTapped) = (ref, cardVersion, parts, isTapped)
        }
    }

    public enum CardFillOutcome: Equatable, Sendable {
        case filled(Set<CardPart.Kind>)
        case failed(String)
    }

    /// Whether a failed look means the host no longer holds the turn: a dropped connection says nothing of it.
    public static func endsTurn(_ error: MCPError) -> Bool {
        switch error {
        case .unreachable, .offline, .timedOut, .streamDropped, .cancelled: false
        default: true
        }
    }

    /// Pure interaction state for one active browser turn, shared by inline CAPTCHAs (sign-in or public) and testable
    /// directly without SwiftUI.
    public struct Flow: Equatable, Sendable {
        public var isActive: Bool = true
        public var isDone: Bool = false
        public var said: String?
        public private(set) var view: View?
        public private(set) var actions: [Action] = []
        public private(set) var endedOutcome: Outcome?
        public private(set) var challenge: Answer?
        /// What he did never reached the page: said until his next one does, or the page is another.
        public private(set) var notLanded: String?
        /// He chose from the list, or put the list or the keyboard away: neither comes back by itself.
        private var isInputAway = false
        /// Where he last pressed: a field inside another site's frame names its place in that frame, not on the page.
        private var pressedY: Double?

        public init() {}

        /// The page's open list, until he chose from it or left it.
        public var list: Select? { view?.dialog == nil && !isInputAway ? view?.select : nil }

        /// The field the keyboard types into, until he put the keyboard away.
        public var field: FocusedField? {
            view?.dialog == nil && view?.select == nil && !isInputAway ? view?.focusedField : nil
        }

        public mutating func putInputAway() { isInputAway = true }

        /// How far the page slides up, in its own points, to keep the field above a keyboard that covers its last
        /// `covered` points; never further than what is covered.
        public func slide(covered: Double, margin: Double = 16) -> Double {
            guard let view, let field, covered > 0 else { return 0 }
            let bottom = max(field.rect.y + field.rect.height, pressedY ?? 0) + margin
            return min(max(bottom - (view.height - covered), 0), covered)
        }

        public mutating func press(x: Double, y: Double) {
            guard isActive, !isDone, let view else { return }
            pressedY = y
            actions.append(.press(generation: view.generation, x: x, y: y))
        }

        public mutating func drag(fromX: Double, fromY: Double, toX: Double, toY: Double) {
            guard isActive, !isDone, let view else { return }
            actions.append(.drag(generation: view.generation, fromX: fromX, fromY: fromY, toX: toX, toY: toY))
        }

        public mutating func scroll(x: Double, y: Double, dx: Double, dy: Double) {
            guard isActive, !isDone, let view else { return }
            pressedY = nil
            // Coalesce back-to-back scroll deltas while one look is in flight so scrolling stays responsive.
            if case .scroll(let g, _, _, let prevDx, let prevDy) = actions.last, g == view.generation, actions.count > 1
            {
                actions[actions.count - 1] = .scroll(
                    generation: g, x: x, y: y, dx: Self.scrolled(prevDx + dx), dy: Self.scrolled(prevDy + dy))
                return
            }
            actions.append(
                .scroll(generation: view.generation, x: x, y: y, dx: Self.scrolled(dx), dy: Self.scrolled(dy)))
        }

        /// The most his computer takes of one scroll, and of one burst of words.
        private static func scrolled(_ by: Double) -> Double { min(max(by, -4000), 4000) }
        private static let longestText = 500

        public mutating func text(_ value: String) {
            guard isActive, !isDone, !value.isEmpty, let view else { return }
            // Coalesce queued text bursts after the in-flight action into one round-trip.
            let value = String(value.prefix(Self.longestText))
            if case .text(let g, let prev) = actions.last, g == view.generation, actions.count > 1,
                prev.count + value.count <= Self.longestText
            {
                actions[actions.count - 1] = .text(generation: g, text: prev + value)
                return
            }
            actions.append(.text(generation: view.generation, text: value))
        }

        public mutating func key(_ key: Key) {
            guard isActive, !isDone, let view else { return }
            if key == .tab { pressedY = nil }
            actions.append(.key(generation: view.generation, key: key))
        }

        public mutating func select(index: Int) {
            guard isActive, !isDone, let view else { return }
            isInputAway = true
            actions.append(.select(generation: view.generation, index: index))
        }

        public mutating func dialog(accept: Bool, promptText: String? = nil) {
            guard isActive, !isDone, let view else { return }
            actions.append(.dialog(generation: view.generation, accept: accept, promptText: promptText))
        }

        public mutating func back() {
            guard isActive, !isDone, let view else { return }
            actions.append(.back(generation: view.generation))
        }

        public mutating func closeTab() {
            guard isActive, !isDone, let view else { return }
            actions.append(.closeTab(generation: view.generation))
        }

        public mutating func finishLook(answer: Answer, after sent: Action?) {
            guard isActive, !isDone else { return }
            // Gone already when the stream showed another page meanwhile: what he did since is not it.
            if let sent, actions.first == sent { actions.removeFirst() }
            said = nil
            switch answer.outcome {
            case .waiting:
                // His next press, Next or another page brings them back.
                switch sent {
                case .press, .key(_, .tab): isInputAway = false
                default: if let url = answer.view?.url, url != view?.url { (isInputAway, pressedY) = (false, nil) }
                }
                let isOther = answer.view.map { $0.generation != view?.generation } ?? false
                view = answer.view ?? view
                let refused = answer.applied == .stale || answer.applied == .missed ? sent : nil
                let lost = [refused].compactMap(\.self) + actions.filter { $0.generation != view?.generation }
                actions.removeAll { $0.generation != view?.generation }
                if let words = lost.lazy.compactMap(\.notLanded).first {
                    notLanded = words
                } else if sent != nil || isOther {
                    notLanded = nil
                }
            case .solved, .signedIn:
                isDone = true
                isActive = false
                endedOutcome = answer.outcome
                (view, actions) = (nil, [])
            case .codeNeeded, .approvalNeeded:
                isActive = false
                challenge = answer
                endedOutcome = answer.outcome
                (view, actions) = (nil, [])
            case .closed, .timedOut, .failed, .unknown:
                isActive = false
                endedOutcome = answer.outcome
                said = answer.why.isEmpty ? nil : answer.why
                (view, actions) = (nil, [])
            }
        }

        public mutating func failLook(_ error: MCPError, after sent: Action?) {
            guard isActive, !isDone else { return }
            // Nothing he tapped before the connection dropped is sent once it is back: he sees the page first.
            actions = []
            said = error.reason
            guard BrowserTurn.endsTurn(error) else { return }
            isActive = false
            endedOutcome = .failed
            (view, actions) = (nil, [])
        }

        public mutating func stop() {
            isActive = false
            (view, actions, said, notLanded) = (nil, [], nil, nil)
        }
    }
}

extension PaymentCard {
    /// What of it a page may ask for; a card with no code or name kept has none to give.
    public var parts: [BrowserTurn.CardPart] {
        [
            .init(part: .number, value: number), .init(part: .expiry, value: expiry.typed),
            code.map { .init(part: .code, value: $0) },
            holder.isEmpty ? nil : .init(part: .holder, value: holder),
        ].compactMap { $0 }
    }
}

/// "Fill card" on a handed-over browser turn (`POST /browser-turn/card`): types his saved card after Face ID, all at
/// once, then part by part into tapped fields when Life couldn't tell them. He presses Pay himself.
@preconcurrency @MainActor @Observable public final class BrowserTurnCardFill {
    public enum Step: Equatable, Sendable { case ready, filling, byHand, filled }
    public typealias Fill =
        @MainActor (_ parts: [BrowserTurn.CardPart], _ isTapped: Bool) async -> BrowserTurn.CardFillOutcome

    public private(set) var step = Step.ready
    public private(set) var byHand: [BrowserTurn.CardPart.Kind] = []
    @ObservationIgnored private var card: PaymentCard?
    @ObservationIgnored private var placed: Set<BrowserTurn.CardPart.Kind> = []
    @ObservationIgnored private var round = 0

    public init() {}

    public func fill(_ read: () async -> PaymentCard?, with fill: Fill) async -> String? {
        guard step != .filling else { return nil }
        letGo()
        let asked = round
        step = .filling
        let read = await read()
        guard asked == round else { return nil }
        guard let read else {
            step = .ready
            return "Card not filled"
        }
        let outcome = await fill(read.parts, false)
        guard asked == round else { return nil }
        switch outcome {
        case .failed(let why):
            step = .ready
            return why
        case .filled(let kinds):
            (card, placed) = (read, kinds)
            return settle()
        }
    }

    public func put(_ kind: BrowserTurn.CardPart.Kind, with fill: Fill) async -> String? {
        guard step == .byHand, let part = card?.parts.first(where: { $0.part == kind }) else { return nil }
        let asked = round
        step = .filling
        let outcome = await fill([part], true)
        guard asked == round else { return nil }
        switch outcome {
        case .failed(let why):
            step = .byHand
            return why
        case .filled(let kinds):
            placed.formUnion(kinds)
            let next = settle()
            return kinds.isEmpty ? "Tap the field on the page first" : next
        }
    }

    public func letGo() {
        round += 1
        (card, byHand, placed) = (nil, [], [])
        if step != .filled { step = .ready }
    }

    private func settle() -> String? {
        guard let card else { return nil }
        let kinds = card.parts.map(\.part)
        guard kinds.allSatisfy({ $0 == .holder || placed.contains($0) }) else {
            (byHand, step) = (kinds, .byHand)
            return nil
        }
        let hasCode = card.code != nil
        (self.card, byHand, step) = (nil, [], .filled)
        return hasCode ? nil : "Type the security code yourself"
    }
}
