import Glance
import LifeUI
import SwiftUI

/// A "Hey Life" ask in the thread while no entry of Life's shows it (`LifeThread.heyLifeBubble`): his "Hey Life…",
/// then the mark beside what `HeyLifePresentation` says, the Live Activity's words. An end for a reason only the
/// phone knows stays here, with its one action, until anything newer lands in the thread.
struct HeyLifeBubble: View {
    let ask: HeyLifeState

    @Environment(\.designCatalog) private var catalog
    @Environment(\.openURL) private var openURL
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var shown: HeyLifePresentation { HeyLifePresentation(ask) }

    var body: some View {
        VStack(alignment: .leading, spacing: catalog.number("thread.speakerGap")) {
            ThreadTurnQuestion(words: "Hey Life…", state: ask.isBeforeEntry ? .waiting : .sent)
            HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                HeyLifeMark(shown, size: 16)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(shown.title)
                        .font(.threadCaption)
                        .foregroundStyle(shown.glyph == .ended ? Palette.fg : Palette.muted)
                        .contentTransition(.opacity)
                    if let subline = shown.subline {
                        Text(subline).font(.threadCaption).foregroundStyle(Palette.faint)
                            .transition(.opacity)
                    }
                    if let action = shown.action {
                        // The action's screen, by the same link the Lock Screen opens.
                        ActionPill(title: action.label, isFilled: false) { openURL(shown.link) }
                            .transition(.opacity)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            .animation(reduceMotion ? Motion.yields : Motion.morph, value: shown)
            .accessibilityElement(children: .combine)
        }
    }
}
