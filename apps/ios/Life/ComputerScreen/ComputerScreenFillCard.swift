import LifeTransport
import LifeUI
import MacLink
import SwiftUI

/// The cards kept on this phone, as his computer's screen needs them.
struct ComputerScreenSavedCards {
    let saved: SavedCards
    /// Grows with each card saved: the key reads them again.
    let additions: @MainActor () -> Int
    let now: @Sendable () -> Date
}

/// "Fill card" under his computer's screen, while a shop's page is in his hands there: Face ID, then his card is in the
/// page. With several cards he picks one, with none he adds one.
struct ComputerScreenFillCard: View {
    let view: ComputerScreenView
    let fill: ComputerScreenCardFill
    let savedCards: ComputerScreenSavedCards
    @State private var cards: [SavedCard] = []
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(Toasts.self) private var toasts

    var body: some View {
        Group {
            if cards.count > 1 {
                Menu {
                    ForEach(cards) { card in
                        Button(card.displayName + " · " + card.face.expires) { use(card) }
                    }
                } label: {
                    mark.foregroundStyle(isNext ? Palette.on : Palette.fg)
                        .frame(minHeight: Metrics.tapTarget)
                        .background(isNext ? Palette.fg : .clear, in: .capsule)
                        .glassEffect(.bar.interactive(), in: .capsule)
                }
                .accessibilityLabel(label)
            } else {
                ComputerScreenKey(label: label, isNext: isNext) {
                    if let card = cards.first { use(card) } else { addFirst() }
                } mark: {
                    mark
                }
            }
        }
        .disabled(fill.step == .filling)
        .accessibilityIdentifier(AID.computerScreenFillCard)
        .motion(Motion.standard, value: fill.step)
        .onChange(of: savedCards.additions(), initial: true) { cards = savedCards.saved.available() ?? cards }
    }

    /// None known: read again, since cards that couldn't be read are not none.
    private func addFirst() {
        guard let read = savedCards.saved.available() else {
            toasts.sayOfCard("Couldn’t read your saved cards. Try again.")
            return
        }
        cards = read
        if read.isEmpty { door.open(.addCard, zoom: .system) } else if read.count == 1 { use(read[0]) }
    }

    private var isNext: Bool { fill.step == .ready || fill.step == .filling }
    private var label: String {
        switch fill.step {
        case .filled: "Filled"
        case .filling: "Filling card"
        case .ready, .byHand: "Fill card"
        }
    }

    private var mark: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            Text(fill.step == .filled ? "Filled" : "Fill card").font(.bodyStrong).fixedSize()
            if fill.step == .filled { Glyph(.tick, size: Metrics.CompactTab.icon) }
        }
        .opacity(fill.step == .filling ? 0 : 1)
        .overlay { if fill.step == .filling { Spinner(size: .small) } }
        .padding(.horizontal, Metrics.Spacing.m)
    }

    private func use(_ saved: SavedCard) {
        Task {
            var isCancelled = false
            let words = await fill.fill {
                await savedCards.saved.card(
                    saved, reason: "Fill \(saved.displayName) on this page", now: savedCards.now(),
                    refused: { isCancelled = $0 == .cancelled })
            } with: {
                await view.fillCard($0, isTapped: $1)
            }
            // His own Cancel says nothing. Any other failure reads the cards again: this one may be gone.
            guard let words, !isCancelled else { return }
            toasts.sayOfCard(words)
            cards = savedCards.saved.available() ?? cards
        }
    }
}

/// The parts of his card, for the fields Life could not tell: he taps a field on the page, then what goes in it.
struct ComputerScreenCardParts: View {
    let view: ComputerScreenView
    let fill: ComputerScreenCardFill
    @Environment(\.dynamicTypeSize) private var size
    @Environment(Toasts.self) private var toasts

    var body: some View {
        if !fill.byHand.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text("Tap an empty field on the page, then what goes in it.")
                    .font(.line).foregroundStyle(Palette.fg)
                    .fixedSize(horizontal: false, vertical: true)
                LazyVGrid(columns: columns, spacing: Metrics.Spacing.zero) {
                    ForEach(fill.byHand, id: \.self) { kind in
                        Button(kind.name) { put(kind) }
                            .buttonStyle(.plain)
                            .font(.bodyStrong).foregroundStyle(Palette.fg)
                            .lineLimit(1).minimumScaleFactor(0.8)
                            .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                            .contentShape(.rect)
                    }
                }
                .disabled(fill.step == .filling)
            }
            .padding(Metrics.Spacing.m)
            .barGlass(in: .rect(cornerRadius: Metrics.Radius.pill))
            .frame(maxWidth: Metrics.cardReadingWidth)
            .appears(Motion.fade)
        }
    }

    private var columns: [GridItem] {
        Array(
            repeating: GridItem(.flexible(), spacing: Metrics.Spacing.zero),
            count: size.isAccessibilitySize ? 2 : fill.byHand.count)
    }

    private func put(_ kind: ComputerScreen.CardPart.Kind) {
        Task {
            if let words = await fill.put(kind, with: { await view.fillCard($0, isTapped: $1) }) {
                toasts.sayOfCard(words)
            }
        }
    }
}

extension ComputerScreen.CardPart.Kind {
    fileprivate var name: String {
        switch self {
        case .number: "Number"
        case .expiry: "Expiry"
        case .code: "Code"
        case .holder: "Name"
        }
    }
}

extension Toasts {
    fileprivate func sayOfCard(_ words: String) {
        post(Toast(mark: .card, isDone: false, title: words), about: .notice("computerCardFill"), stay: .seconds(4))
    }
}
