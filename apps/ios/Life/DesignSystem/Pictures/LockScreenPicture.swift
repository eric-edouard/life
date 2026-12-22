import LifeUI
import SwiftUI

/// A notification in the lock screen's picture.
struct LockScreenNotice: Equatable {
    let title: String
    let time: String
    /// Whether it reaches him; one held back shows only when `reason` says which exception did it.
    var isShown = true
    var reason: String?
}

/// The top of his phone's lock screen with what Life notifies him of: what the choice above it does, never a control.
struct LockScreenPicture: View {
    let notices: [LockScreenNotice]
    /// How many came before the first one drawn.
    var earlier = 0

    var body: some View {
        let drawn = notices.filter { $0.isShown || $0.reason != nil }
        VStack(spacing: Metrics.Spacing.xs) {
            if drawn.isEmpty {
                Text("Nothing to show").font(.titleLight).foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity).padding(.top, Metrics.Spacing.xxl)
            }
            if earlier > 0 { Text("\(earlier) earlier").font(.line).foregroundStyle(Palette.muted) }
            // Life may give one card twice in a day (held, then sent), so a line's place in the day is its identity.
            ForEach(Array(drawn.enumerated()), id: \.offset) { banner($0.element).appears() }
            Spacer(minLength: Metrics.Spacing.xl)
        }
        .padding(.horizontal, Metrics.Spacing.row)
        .padding(.top, Metrics.Settings.lockTop)
        .frame(maxWidth: .infinity, minHeight: Metrics.Settings.lockScreen - Metrics.Settings.lockFrame)
        .background(Palette.paper, in: top(Metrics.Settings.lockScreenRadius))
        .overlay(alignment: .top) {
            RoundedRectangle(cornerRadius: Metrics.Settings.notchHeight / 2, style: .continuous).fill(Palette.frame)
                .frame(width: Metrics.Settings.notchWidth, height: Metrics.Settings.notchHeight)
                .padding(.top, Metrics.Spacing.row)
        }
        .padding([.horizontal, .top], Metrics.Settings.lockFrame)
        .background(Palette.frame, in: top(Metrics.Settings.lockRadius))
        .mask {
            LinearGradient(
                stops: [.init(color: .black, location: 0.92), .init(color: .clear, location: 1)], startPoint: .top,
                endPoint: .bottom)
        }
        .motion(Motion.morph, value: notices)
    }

    private func banner(_ notice: LockScreenNotice) -> some View {
        HStack(spacing: Metrics.Spacing.s) {
            Glyph(notice.isShown ? .life : .pause, size: Metrics.Settings.bannerMark * 0.62)
                .foregroundStyle(notice.isShown ? Palette.on : Palette.fg)
                .frame(width: Metrics.Settings.bannerMark, height: Metrics.Settings.bannerMark)
                .background(
                    notice.isShown ? Palette.fg : Palette.tint,
                    in: .rect(cornerRadius: Metrics.Settings.bannerMarkRadius))
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                Text(notice.title).font(.lineStrong)
                    .foregroundStyle(notice.isShown ? Palette.fg : Palette.muted)
                if let reason = notice.reason {
                    Text(reason).font(.line).foregroundStyle(Palette.muted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(notice.time).font(.monoTime).foregroundStyle(Palette.muted)
        }
        .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.xs)
        .frame(minHeight: Metrics.Settings.banner)
        .background(
            notice.isShown ? Palette.tint : .clear, in: .rect(cornerRadius: Metrics.Settings.bannerRadius))
    }

    private func top(_ radius: CGFloat) -> some Shape {
        UnevenRoundedRectangle(topLeadingRadius: radius, topTrailingRadius: radius, style: .continuous)
    }
}
