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
    /// What an even use would leave now: marked across the bar. More than the mark is left when he is under pace.
    var pace: UsagePace?

    var body: some View {
        GeometryReader { space in
            if let left, left > 0 {
                Capsule().fill(color).frame(width: max(height, space.size.width * min(1, left)))
            }
        }
        .frame(height: height)
        .background(Palette.line, in: .capsule)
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
            let place: Double = min(0.98, max(0.02, pace.evenLeft))
            GeometryReader { space in
                Capsule().frame(width: width, height: height + Metrics.Spacing.s)
                    .position(x: space.size.width * place, y: height / 2)
            }
        }
    }
}

/// Under a usage bar: the pace, then when it is full again. One under the other when they don't fit side by side.
struct UsageFoot: View {
    let pace: UsagePace?
    let words: String?
    /// The words themselves need him.
    var isFlagged = false

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m) {
                paceWords
                if pace != nil { Spacer(minLength: Metrics.Spacing.zero) }
                foot
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                paceWords
                foot
            }
        }
        .font(.line).multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var paceWords: some View {
        if let pace { Text(pace.words).foregroundStyle(pace.isPressing ? Palette.flag : Palette.muted) }
    }

    @ViewBuilder private var foot: some View {
        if let words {
            Text(words).foregroundStyle(isFlagged ? Palette.flag : Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
