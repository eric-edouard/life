import ActivityKit
import Glance
import LifeUI
import SwiftUI
import WidgetKit

/// A "Hey Life" ask outside Life: the Lock Screen, and the Dynamic Island where the phone has one. Everything it says
/// is `HeyLifePresentation`'s, the same as the thread's bubble; past its `staleDate` with no news it says so
/// (`HeyLifeState.shown(isStale:)`). A tap opens the ask's entry, or its action's screen (`HeyLifePresentation.link`).
struct HeyLifeActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: HeyLifeActivityAttributes.self) { context in
            let shown = HeyLifePresentation(context.state.shown(isStale: context.isStale))
            HeyLifeLockScreen(shown: shown)
                .activityBackgroundTint(Palette.bg)
                .activitySystemActionForegroundColor(Palette.fg)
                .widgetURL(shown.link)
        } dynamicIsland: { context in
            let shown = HeyLifePresentation(context.state.shown(isStale: context.isStale))
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HeyLifeMark(shown, size: 28, isAnimated: false).padding(.leading, Metrics.Spacing.xs)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    HeyLifeWords(shown: shown).frame(maxWidth: .infinity, alignment: .leading)
                }
            } compactLeading: {
                HeyLifeMark(shown, size: 16, isAnimated: false)
            } compactTrailing: {
                Text(shown.word).font(.caption.weight(.medium)).foregroundStyle(Palette.fg)
            } minimal: {
                HeyLifeMark(shown, size: 16, isAnimated: false)
            }
            .widgetURL(shown.link)
        }
    }
}

/// The Lock Screen's: the mark beside the state's words.
struct HeyLifeLockScreen: View {
    let shown: HeyLifePresentation

    var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            HeyLifeMark(shown, size: 24, isAnimated: false)
            HeyLifeWords(shown: shown)
            Spacer(minLength: 0)
        }
        .padding(Metrics.Spacing.l)
    }
}

/// The state's line and what follows it: a reason in full (the owner: "show anyways, human readable, extensive"),
/// the answer's first line, Life's latest step, or "You can keep talking." only while that is true.
struct HeyLifeWords: View {
    let shown: HeyLifePresentation

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
            Text(shown.title)
                .font(.headline)
                .foregroundStyle(Palette.fg)
                .lineLimit(shown.glyph == .ended ? 4 : 2)
                .contentTransition(.opacity)
            if let subline = shown.subline {
                Text(subline)
                    .font(.subheadline)
                    .foregroundStyle(Palette.muted)
                    .lineLimit(2)
                    .contentTransition(.opacity)
            }
            if let action = shown.action {
                Text(action.label).font(.subheadline.weight(.semibold)).foregroundStyle(Palette.fg)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}
