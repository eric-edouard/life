import LifeWire
import SwiftUI

/// In the draft's own bubble when no draft came: what the message could be about, a tap each. With no idea to tap, the ask
/// may have failed, so it never says there was nothing to write. The
/// bubble he watched Life work in opens to hold them, and closes on the one he picks.
struct DraftSuggestions: View {
    let suggestions: [LifeBlock.Question.Answer]
    let look: ChatLook
    /// Nil while Life is out of reach.
    let pick: ((String) -> Void)?

    /// A row sits as far from the bubble's sides as from its foot, so their corners share one centre.
    private static let overhang: CGFloat = ChatLook.insetX - ChatLook.insetY

    /// As a file's size in a bubble: the words' own ink, quieter.
    private static let quiet = Palette.fg.opacity(Metrics.Opacity.faded + Metrics.Opacity.earlier)

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(suggestions.isEmpty ? "No draft came back" : "Nothing obvious to send right now")
                    .font(.line).foregroundStyle(Self.quiet)
                Text("What should it be about?").font(.bodyStrong).accessibilityAddTraits(.isHeader)
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, Metrics.Spacing.tight)
            if !suggestions.isEmpty {
                VStack(spacing: Metrics.Spacing.compact) {
                    ForEach(Array(suggestions.enumerated()), id: \.offset) { at, suggestion in
                        row(suggestion).arrives(after: at)
                    }
                }
                .padding(.horizontal, -Self.overhang)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func row(_ suggestion: LifeBlock.Question.Answer) -> some View {
        Button {
            pick?(suggestion.answer)
        } label: {
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(suggestion.answer).font(.bodyStrong).foregroundStyle(Palette.fg)
                if let why = suggestion.why { Text(why).font(.line).foregroundStyle(Self.quiet) }
            }
            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
            .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
            .background(look.fill(.washed), in: .rect(cornerRadius: ChatLook.radius - ChatLook.insetY))
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: Metrics.Question.pressed))
        .disabled(pick == nil)
    }
}
