import MacLink
import Observation

extension ComputerScreen {
    /// One part of his payment card, as `POST /computer-screen/card` takes it. `description` never shows its value.
    public struct CardPart: Encodable, Equatable, Sendable, CustomStringConvertible {
        public enum Kind: String, Encodable, Sendable { case number, expiry, code, holder }
        public let part: Kind
        let value: String
        public var description: String { "CardPart(\(part.rawValue))" }
    }

    /// His card for the page on his computer's screen, or, `isTapped`, one part of it for the field he tapped there.
    public struct CardWrite: Encodable, Equatable, Sendable {
        let view: String
        let parts: [CardPart]
        let isTapped: Bool?
    }
}

extension PaymentCard {
    /// What of it a page may ask for; a card with no code or name kept has none to give.
    public var parts: [ComputerScreen.CardPart] {
        [
            .init(part: .number, value: number), .init(part: .expiry, value: expiry.typed),
            code.map { .init(part: .code, value: $0) },
            holder.isEmpty ? nil : .init(part: .holder, value: holder),
        ].compactMap { $0 }
    }
}

/// "Fill card" on his computer's screen: his card typed into the shop's page after Face ID, all at once, then part by part
/// into the fields he taps when Life could not tell them. He presses Pay himself. The card is held here only meanwhile.
@preconcurrency @MainActor @Observable public final class ComputerScreenCardFill {
    public enum Step: Equatable, Sendable { case ready, filling, byHand, filled }
    public typealias Fill =
        @MainActor (_ parts: [ComputerScreen.CardPart], _ isTapped: Bool) async ->
        ComputerScreenView.CardFillOutcome

    public private(set) var step = Step.ready
    /// The parts he may put in a field himself.
    public private(set) var byHand: [ComputerScreen.CardPart.Kind] = []
    @ObservationIgnored private var card: PaymentCard?
    @ObservationIgnored private var placed: Set<ComputerScreen.CardPart.Kind> = []
    /// What comes back for a screen he left is no longer his to use.
    @ObservationIgnored private var round = 0

    public init() { /* Nothing is filled yet. */  }

    /// Fills the page with the card `read` gives after Face ID. Answers what to tell him; nil: the screen shows it.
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
        case .needsUpdate:
            step = .ready
            return nil
        case .filled(let kinds):
            (card, placed) = (read, kinds)
            return settle()
        }
    }

    /// His tap on a part, for the field he tapped on the page.
    public func put(_ kind: ComputerScreen.CardPart.Kind, with fill: Fill) async -> String? {
        guard step == .byHand, let part = card?.parts.first(where: { $0.part == kind }) else { return nil }
        let asked = round
        step = .filling
        let outcome = await fill([part], true)
        guard asked == round else { return nil }
        switch outcome {
        case .failed(let why):
            step = .byHand
            return why
        case .needsUpdate:
            step = .byHand
            return nil
        case .filled(let kinds):
            placed.formUnion(kinds)
            let next = settle()
            return kinds.isEmpty ? "Tap the field on the page first" : next
        }
    }

    /// The screen is gone or away: the card goes with it.
    public func letGo() {
        round += 1
        (card, byHand, placed) = (nil, [], [])
        if step != .filled { step = .ready }
    }

    /// Filled once the page holds all it must; not every page asks for the name.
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
