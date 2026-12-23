import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// "How am I doing?": one quiet pill under a settled ask, its own row. A tap keeps the picked mark, says "Thanks" and
/// dims the row; the cross takes it away.
struct RatingRow: View {
    var question = "How am I doing?"
    /// The mark he gave: the others and the cross go, the row says "Thanks" and dims.
    var picked: Reaction?
    var pick: (Reaction) -> Void = { _ in }
    var close: () -> Void = {}
    /// A mark's id for the end-to-end tests.
    var identify: (Reaction) -> String? = { _ in nil }

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: Metrics.Spacing.s) {
                words
                Spacer(minLength: 0)
                marks
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                words.padding(.top, Metrics.Spacing.s)
                HStack(spacing: Metrics.Spacing.s) { marks }
            }
        }
        .buttonStyle(.plain).padding(.horizontal, Metrics.Spacing.l)
        .background(Palette.card, in: .rect(cornerRadius: Metrics.tapTarget / 2))
        .opacity(picked == nil ? 1 : Metrics.Opacity.faded)
        .motion(Motion.standard, value: picked)
    }

    private var words: some View {
        Text(picked == nil ? question : "Thanks").font(.line).foregroundStyle(Palette.muted)
            .contentTransition(.opacity)
    }

    @ViewBuilder private var marks: some View {
        ForEach(Reaction.rating, id: \.self) { mark in
            Button {
                pick(mark)
            } label: {
                ReactionMark(reaction: mark).fixedSize()
                    .frame(minWidth: Metrics.ratingMark, minHeight: Metrics.tapTarget).contentShape(.rect)
            }
            // Read as its word, never the emoji (whose glyph overflows its text box: the audit's "clipped").
            .accessibilityRepresentation {
                Button {
                    pick(mark)
                } label: {
                    Image(systemName: "star")
                }
                .accessibilityLabel(
                    ["bad": "Not good", "okay": "Good", "good": "Great"][RatingMark.of(mark).rawValue] ?? "Rate")
            }
            .identified(identify(mark))
            .scaleEffect(picked == mark ? 1.1 : 1).opacity(picked == nil || picked == mark ? 1 : 0)
            .disabled(picked != nil)
        }
        if picked == nil {
            Button(action: close) {
                Glyph(.close, size: 14).foregroundStyle(Palette.faint).frame(
                    width: Metrics.ratingMark, height: Metrics.tapTarget)
            }
            .accessibilityLabel(GlanceCopy.close)
        }
    }
}
