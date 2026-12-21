import ActivityKit
import AppIntents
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
            let state = context.state.shown(isStale: context.isStale)
            let shown = HeyLifePresentation(state)
            HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                HeyLifeLockScreen(shown: shown)
                if state.canCancel {
                    cancelButton(askID: state.id)
                        .padding(.trailing, Metrics.Spacing.l)
                }
            }
            .activityBackgroundTint(Palette.bg)
            .activitySystemActionForegroundColor(Palette.fg)
            .widgetURL(shown.link)
        } dynamicIsland: { context in
            let state = context.state.shown(isStale: context.isStale)
            let shown = HeyLifePresentation(state)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    HeyLifeMark(shown, size: 28, isAnimated: false).padding(.leading, Metrics.Spacing.xs)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if state.canCancel {
                        cancelButton(askID: state.id)
                            .padding(.trailing, Metrics.Spacing.xs)
                    }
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

    private func cancelButton(askID: UUID) -> some View {
        Button(intent: CancelHeyLifeIntent(askID: askID.uuidString)) {
            Glyph(.close, size: 13)
                .foregroundStyle(Palette.fg)
                .frame(width: 28, height: 28)
                .background(Circle().fill(Palette.tint))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Cancel")
    }
}
