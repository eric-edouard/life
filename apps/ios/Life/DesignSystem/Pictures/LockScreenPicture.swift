import LifeUI
import SwiftUI

/// A notification in the lock screen's picture.
struct LockScreenNotice: Equatable {
    let title: String
    let time: String
    /// Whether it reached him; else it is dimmed, `reason` naming the exception that held it.
    var isShown = true
    var reason: String?
}

/// The top of his phone's lock screen with what Life notifies him of: what the choice above it does, never a control.
struct LockScreenPicture: View {
    let notices: [LockScreenNotice]
    /// How many came before the first one drawn.
    var earlier = 0

    var body: some View {
        // Only as tall as its notifications, so what follows the picture shows.
        PhoneTopPicture(height: Metrics.Settings.lockFrame) {
            VStack(spacing: Metrics.Spacing.xs) { shown }.padding(.horizontal, Metrics.Spacing.row)
        }
        .motion(Motion.morph, value: notices)
    }

    @ViewBuilder private var shown: some View {
        if notices.isEmpty {
            Text("Nothing to show").font(.titleLight).foregroundStyle(Palette.muted)
                .frame(maxWidth: .infinity).padding(.top, Metrics.Spacing.xxl)
        }
        if earlier > 0 { Text("\(earlier) earlier").font(.line).foregroundStyle(Palette.muted) }
        // Life may give one card twice in a day (held, then sent), so a line's place in the day is its identity.
        ForEach(Array(notices.enumerated()), id: \.offset) { banner($0.element).appears() }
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
}
