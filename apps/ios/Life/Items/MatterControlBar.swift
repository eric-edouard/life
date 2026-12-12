import LifeWire
import LifeUI
import SwiftUI

struct MatterControlBar: View {
    let matterId: String
    let mover: Matter.NextMover
    /// Its line under who moves next: how it closed, else what Life may do on it unasked while Life moves it.
    let detail: String?
    let canChangeResponsibility: Bool
    let isBusy: Bool
    let isDisabled: Bool
    let failureReason: String?
    let toggleHold: () -> Void

    private var isOwnerHolding: Bool { mover == .owner }

    private var dotColor: Color {
        switch mover {
        case .life: Palette.ok
        case .owner: Palette.fg
        case .waitingOnSomeone, .closed: Palette.muted
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.m) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    HStack(spacing: Metrics.Spacing.s) {
                        Circle()
                            .fill(dotColor)
                            .frame(width: Metrics.flagDot, height: Metrics.flagDot)
                            .accessibilityHidden(true)
                        Text(mover.label)
                            .font(.bodyStrong)
                            .foregroundStyle(Palette.fg)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if let detail {
                        Text(detail)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.leading, Metrics.flagDot + Metrics.Spacing.s)
                    }
                }
                Spacer(minLength: 0)
                if canChangeResponsibility {
                    Button(isOwnerHolding ? "Let Life handle it" : "I’m handling it", action: toggleHold)
                        .buttonStyle(.pill(.quiet, size: .compact, isBusy: isBusy))
                        .disabled(isDisabled || isBusy)
                        .identified(AID.matterHold(matterId))
                }
            }
            .padding(.horizontal, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.s)
            .card(Palette.paper)

            if let failureReason, !failureReason.isEmpty {
                Text(failureReason)
                    .font(.line)
                    .foregroundStyle(Palette.flag)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}
