import LifeTransport
import LifeUI
import MacLink
import SwiftUI

/// The cards kept on this phone, as a browser turn needs them.
struct BrowserTurnSavedCards {
    let saved: SavedCards
    /// Grows with each card saved: the control reads them again.
    let additions: @MainActor () -> Int
    let now: @Sendable () -> Date
}

/// "Fill card" under a full-screen browser turn (`POST /browser-turn/card`): Face ID, then his card is filled on the
/// page over the Mac link. With several cards he picks one; with none he adds one.
struct BrowserTurnFillCard: View {
    let fill: BrowserTurnCardFill
    let savedCards: BrowserTurnSavedCards
    let isReady: Bool
    let sendFill: BrowserTurnCardFill.Fill
    /// What to tell him, on the page itself: a toast stays under a cover.
    let say: @MainActor (String) -> Void
    @State private var cards: [SavedCard] = []
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        Group {
            if cards.count > 1 {
                Menu {
                    ForEach(cards) { card in
                        Button(card.displayName + " · " + card.face.expires) { use(card) }
                    }
                } label: {
                    label
                }
                .menuStyle(.button)
            } else {
                Button {
                    if let card = cards.first { use(card) } else { addFirst() }
                } label: {
                    label
                }
            }
        }
        .buttonStyle(
            .pill(isReady && fill.step != .filled ? .filled : .quiet, size: .row, isBusy: fill.step == .filling)
        )
        .disabled(!isReady || fill.step == .filling)
        .accessibilityLabel(fill.step == .filled ? "Filled" : fill.step == .filling ? "Filling card" : "Fill card")
        .accessibilityIdentifier(AID.browserTurnFillCard)
        .onChange(of: savedCards.additions(), initial: true) { cards = savedCards.saved.available() ?? cards }
    }

    /// None known: read again, since cards that couldn't be read are not none.
    private func addFirst() {
        guard let read = savedCards.saved.available() else {
            say("Couldn’t read your saved cards. Try again.")
            return
        }
        cards = read
        if read.isEmpty { door.open(.vault(.addCard), zoom: .system) } else if read.count == 1 { use(read[0]) }
    }

    private var label: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            Text(fill.step == .filled ? "Filled" : "Fill card")
            if fill.step == .filled { Glyph(.tick, size: Metrics.CompactTab.icon) }
        }
    }

    private func use(_ saved: SavedCard) {
        Task {
            var isCancelled = false
            let words = await fill.fill {
                await savedCards.saved.card(
                    saved, reason: "Fill \(saved.displayName) on this page", now: savedCards.now(),
                    refused: { isCancelled = $0 == .cancelled })
            } with: { parts, isTapped in
                await sendFill(parts, isTapped)
            }
            // His own Cancel says nothing. Any other failure reads the cards again: this one may be gone.
            guard let words, !isCancelled else { return }
            say(words)
            cards = savedCards.saved.available() ?? cards
        }
    }
}

/// The parts of his card, for fields Life could not tell: he taps an empty field on the page, then what goes in it.
struct BrowserTurnCardParts: View {
    let fill: BrowserTurnCardFill
    let sendFill: BrowserTurnCardFill.Fill
    let say: @MainActor (String) -> Void
    @Environment(\.dynamicTypeSize) private var size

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
            // Solid: the site's own page is often white, and shows through glass.
            .background(Palette.sheet, in: .rect(cornerRadius: Metrics.Radius.pill))
            .frame(maxWidth: Metrics.cardReadingWidth)
            .appears(Motion.fade)
        }
    }

    private var columns: [GridItem] {
        Array(
            repeating: GridItem(.flexible(), spacing: Metrics.Spacing.zero),
            count: size.isAccessibilitySize ? 2 : fill.byHand.count)
    }

    private func put(_ kind: BrowserTurn.CardPart.Kind) {
        Task {
            if let words = await fill.put(kind, with: sendFill) { say(words) }
        }
    }
}

extension BrowserTurn.CardPart.Kind {
    fileprivate var name: String {
        switch self {
        case .number: "Number"
        case .expiry: "Expiry"
        case .code: "Code"
        case .holder: "Name"
        }
    }
}
