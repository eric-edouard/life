import LifeUI
import LifeWire
import SwiftUI

/// What is left on one AI account, as a flat bar. `left` nil or none: the track stays empty, and the words beside it
/// tell used up from unknown.
struct UsageBar: View {
    /// From 0 to 1.
    let left: Double?
    var color = Palette.ai
    var height = Metrics.Settings.usageBar
    /// What an even use would leave now: marked across the bar. More than the mark is left when he is under pace; when
    /// he is ahead, the stretch he went too far is tinted.
    var pace: UsagePace?

    var body: some View {
        GeometryReader { space in
            let width: CGFloat = space.size.width
            if let left, left > 0 {
                let filled: CGFloat = max(height, width * CGFloat(min(1, left)))
                if let pace, pace.state == .ahead {
                    // From under the bar's round end, so no notch shows between the two.
                    let from: CGFloat = max(0, filled - height / 2)
                    let to: CGFloat = width * CGFloat(pace.place)
                    Rectangle().fill(color.opacity(Metrics.Settings.paceTint))
                        .frame(width: max(0, to - from)).offset(x: from)
                }
                Capsule().fill(color).frame(width: filled)
            }
        }
        .frame(height: height)
        .background(Palette.line)
        .clipShape(.capsule)
        .overlay {
            // The gap is cut out of the bar, so whatever page is behind shows on both sides of the mark.
            upright(width: Metrics.Settings.paceMark + Metrics.Settings.paceGap * 2).blendMode(.destinationOut)
        }
        .compositingGroup()
        .overlay { upright(width: Metrics.Settings.paceMark).foregroundStyle(Palette.fg) }
        .motion(Motion.morph, value: left)
        .accessibilityHidden(true)
    }

    /// The pace's place, a little taller than the bar and never past its ends.
    @ViewBuilder private func upright(width: CGFloat) -> some View {
        if let pace {
            GeometryReader { space in
                Capsule().frame(width: width, height: height + Metrics.Spacing.s)
                    .position(x: space.size.width * CGFloat(pace.place), y: height / 2)
            }
        }
    }
}

/// Under a usage bar: the pace in words, centred under its mark.
struct UsageFoot: View {
    let pace: UsagePace

    var body: some View {
        UnderMark(place: pace.place) {
            Text(pace.words).font(pace.state == .ahead ? .lineStrong : .line)
                .foregroundStyle(pace.state == .ahead ? Palette.fg : Palette.muted)
                .multilineTextAlignment(.center)
                .accessibilityLabel(pace.spoken)
        }
    }
}

/// One thing centred under a place along the width, from 0 to 1, and kept whole at both ends.
private struct UnderMark: Layout {
    let place: Double

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let own: CGSize = size(of: subviews, in: proposal.width)
        return CGSize(width: proposal.width ?? own.width, height: own.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let own: CGSize = size(of: subviews, in: bounds.width)
        let half: CGFloat = own.width / 2
        let x: CGFloat = min(bounds.width - half, max(half, bounds.width * CGFloat(place)))
        subviews.first?.place(
            at: CGPoint(x: bounds.minX + x, y: bounds.minY), anchor: .top, proposal: ProposedViewSize(own))
    }

    private func size(of subviews: Subviews, in width: CGFloat?) -> CGSize {
        subviews.first?.sizeThatFits(ProposedViewSize(width: width, height: nil)) ?? .zero
    }
}

#if DEBUG
    private struct UsageBarStates: View {
        private static let paces: [(left: Double, pace: UsagePace?)] = [
            (0.46, UsagePace(state: .ahead, evenLeft: 0.66)), (0.62, UsagePace(state: .on, evenLeft: 0.66)),
            (0.79, UsagePace(state: .under, evenLeft: 0.41)), (0.04, UsagePace(state: .ahead, evenLeft: 0.5)),
            (0.97, UsagePace(state: .on, evenLeft: 1)), (0.03, UsagePace(state: .on, evenLeft: 0)), (0.71, nil),
        ]

        var body: some View {
            VStack(spacing: Metrics.Spacing.xl) {
                ForEach(Self.paces.indices, id: \.self) { index in
                    let state = Self.paces[index]
                    VStack(spacing: Metrics.Spacing.s) {
                        UsageBar(left: state.left, pace: state.pace)
                        if let pace = state.pace { UsageFoot(pace: pace) }
                    }
                }
                UsageBar(left: 0)
                UsageBar(left: nil)
            }
            .padding(Metrics.gutter)
            .frame(maxHeight: .infinity)
            .background(Palette.bg)
        }
    }

    #Preview("Every pace, light") { UsageBarStates().preferredColorScheme(.light) }
    #Preview("Every pace, dark") { UsageBarStates().preferredColorScheme(.dark) }
    #Preview("Every pace, large text") { UsageBarStates().dynamicTypeSize(.accessibility3) }
#endif
