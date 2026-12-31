import LifeUI
import LifeWire
import SwiftUI

/// What the screen shows of the card it was opened for: its title over the picture, which opens its page.
struct ComputerScreenCardBar: View {
    let title: String
    let viewCard: () -> Void

    var body: some View {
        Button(action: viewCard) {
            HStack(spacing: Metrics.Spacing.m) {
                Text(title).font(.lineStrong).foregroundStyle(Palette.fg).accessibleLineLimit(1)
                Text("Card").font(.line).foregroundStyle(Palette.muted).fixedSize()
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(minHeight: Metrics.tapTarget)
            .glassEffect(.bar.interactive(), in: .capsule)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(title)
        .accessibilityHint("Opens the card")
        .accessibilityIdentifier(AID.computerScreenCard)
    }
}

/// The card's one answer under the picture; when Life did not take it, why, and what he can do.
struct ComputerScreenDone: View {
    struct Failure: Equatable {
        let line: String
        let canTryAgain: Bool
    }

    /// Nil: only the card's page can answer it.
    let label: String?
    /// Quiet while his card is still to be filled.
    let isNext: Bool
    let isAnswering: Bool
    let failure: Failure?
    let answer: () -> Void
    let viewCard: () -> Void

    var body: some View {
        Group {
            if let failure, !isAnswering {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    Text(failure.line).font(.line).foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier(AID.computerScreenFailure)
                    HStack(spacing: Metrics.Spacing.s) {
                        Button("View card", action: viewCard).buttonStyle(.pill(.quiet, size: .row))
                        if label != nil, failure.canTryAgain {
                            Button(PhoneCopy.tryAgain, action: answer).buttonStyle(.pill(.filled, size: .row))
                                .accessibilityIdentifier(AID.computerScreenDone)
                        }
                    }
                }
                .padding(Metrics.Spacing.m)
                .barGlass(in: .rect(cornerRadius: Metrics.Radius.pill))
            } else if let label {
                Button(label, action: answer)
                    .buttonStyle(.pill(isNext ? .filled : .quiet, size: .row, isBusy: isAnswering))
                    .accessibilityIdentifier(AID.computerScreenDone)
            }
        }
        .frame(maxWidth: Metrics.cardReadingWidth)
        .padding(.horizontal, Metrics.Spacing.l)
        .padding(.bottom, Metrics.Spacing.s)
    }
}
