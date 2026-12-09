import LifeUI
import SwiftUI

/// Life's quick suggestions over a chat's field (§10.5, §7.2): up to 3 glass chips (no stroke, no shadow), each its first
/// bubble's words on one line, then "· 2 messages" when it is several bubbles. A tap hands its index back, and the page
/// loads its bubbles into the field as rows he can edit; nothing is sent. None: nothing is drawn.
struct SuggestionChips: View {
    /// Each suggestion's bubbles, in order.
    let suggestions: [[String]]
    let pick: (Int) -> Void

    var body: some View {
        let shown = Array(suggestions.prefix(3).enumerated()).filter { !($0.element.first ?? "").isEmpty }
        if !shown.isEmpty {
            ScrollView(.horizontal) {
                GlassEffectContainer(spacing: Metrics.Spacing.s) {
                    HStack(spacing: Metrics.Spacing.s) {
                        ForEach(shown, id: \.offset) { index, bubbles in
                            Button {
                                pick(index)
                            } label: {
                                HStack(spacing: Metrics.Spacing.xs) {
                                    Text(bubbles[0]).font(.heading).lineLimit(1)
                                    if bubbles.count > 1 {
                                        Text("· \(bubbles.count) messages").font(.meta).monospacedDigit()
                                            .foregroundStyle(Palette.muted).fixedSize()
                                    }
                                }
                                .foregroundStyle(Palette.fg)
                                .padding(.horizontal, Metrics.Spacing.m)
                                .frame(maxWidth: Metrics.Chat.thumb)
                                .frame(minHeight: Metrics.chip)
                                .glassEffect(.regular.interactive(), in: .capsule)
                                .frame(minHeight: Metrics.tapTarget)
                                .contentShape(.capsule)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(
                                bubbles.count > 1
                                    ? "Suggested, \(bubbles.count) messages: \(bubbles.joined(separator: ", "))"
                                    : "Suggested: \(bubbles[0])")
                            .appears(Motion.appears)
                        }
                    }
                    .padding(.horizontal, Metrics.Spacing.m)
                }
            }
            .scrollIndicators(.hidden)
            .motion(Motion.rise, value: suggestions)
        }
    }
}
