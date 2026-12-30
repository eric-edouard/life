import LifeUI
import LifeWire
import SwiftUI

/// What he is about to send in a language he may not read, for his yes (the owner, 23 Dec 2026).
struct TranslationReview {
    /// The languages as he reads them ("English", "Thai").
    let his: String
    let theirs: String
    let look: ChatLook
    /// A draft's message he rewrote: it is saved, nothing goes.
    let isDraft: Bool
    /// Where they are among his messages.
    let indices: [Int]
    /// Each message he wrote, in order; its translation once Life has it.
    var bubbles: [ComposerBubble]
    /// How many messages he has in all, those that need no translation too.
    let count: Int
    /// Why there is no translation, word for word.
    var failure: String?
    /// Goes exactly as shown.
    let confirm: () -> Void
    let retry: () -> Void
    /// Back to his words, as they were.
    let edit: () -> Void

    var isReady: Bool { bubbles.allSatisfy { $0.outgoing(isTranslated: true) != nil } }
    /// Whether what it shows is still what would go: read by place, for a name or a link translates to itself.
    func stands(over now: [ComposerBubble]) -> Bool {
        isReady && now.count == count && indices.allSatisfy(now.indices.contains) && bubbles == indices.map { now[$0] }
    }
    var differs: Bool { bubbles.contains { $0.differs != nil } }
}

/// A page's bottom bar, whose composer may ask for his yes on a translation over that whole page (a chat draft's own).
struct BarWithTranslationReview<Bar: View>: ViewModifier {
    @ViewBuilder let bar: (Binding<TranslationReview?>) -> Bar
    @State private var review: TranslationReview?
    @Environment(\.isTopLayer) private var isTopLayer

    func body(content: Content) -> some View {
        content
            .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) { bar($review) }
            .overlay {
                if let review { TranslationReviewOverlay(review: review).transition(.opacity) }
            }
            .transformPreference(ChatInteraction.self) { [isTopLayer, isReviewing = review != nil] value in
                if !isTopLayer { value = .idle } else if isReviewing { value = .reviewing }
            }
    }
}

/// The review over the chat and its field: his words, what goes in the chat's language as its bubble, and what that says
/// back in his, then whether it says the same. Everything has its place from the start, so a translation landing never
/// moves it; Send stays off until all of it is there.
struct TranslationReviewOverlay: View {
    let review: TranslationReview

    var body: some View {
        ZStack {
            PageVeil(close: review.edit)
            ScrollView {
                VStack(spacing: Metrics.Spacing.xxl) {
                    ForEach(Array(review.bubbles.enumerated()), id: \.offset) { steps(of: $1) }
                    if let failure = review.failure { failed(failure) }
                }
                .multilineTextAlignment(.center)
                .padding(.horizontal, Metrics.Spacing.xl).padding(.vertical, Metrics.Spacing.xl)
                .frame(maxWidth: Metrics.cardReadingWidth)
                .frame(maxWidth: .infinity)
            }
            .contentShape(.rect)
            .onTapGesture(perform: review.edit)
            .defaultScrollAnchor(.center, for: .alignment)
            .scrollBounceBehavior(.basedOnSize)
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .safeAreaBar(edge: .bottom) { keys }
        }
        .motion(Motion.standard, value: review.isReady)
        .motion(Motion.standard, value: review.failure)
        .haptic(trigger: review.isReady) { _, isReady in
            isReady ? (review.differs ? .warning : .success) : nil
        }
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, review.edit)
    }

    private func steps(of bubble: ComposerBubble) -> some View {
        let going = bubble.outgoing(isTranslated: true)
        return VStack(spacing: Metrics.Spacing.m) {
            Text(bubble.words).font(.threadBody).foregroundStyle(Palette.fg)
            step(review.theirs)
            ZStack {
                if let going {
                    Text(going.text).foregroundStyle(review.look.ink(.sent))
                        .transition(Motion.replaces)
                } else {
                    // His own words hold the place of theirs.
                    waiting(bubble.words).transition(Motion.replaces)
                }
            }
            .font(.ownerMessage)
            .padding(.horizontal, ChatLook.insetX).padding(.vertical, ChatLook.insetY)
            .background(
                review.look.fill(going == nil ? .washed : .sent), in: .rect(cornerRadius: ChatLook.radius))
            step("Back in \(review.his)")
            ZStack {
                if going != nil {
                    Text(bubble.backTranslation ?? bubble.words).foregroundStyle(Palette.fg)
                        .transition(Motion.replaces)
                } else {
                    Text(bubble.words).hidden()
                }
            }
            .font(.threadBody)
            verdict(of: bubble, isReady: going != nil)
                .padding(.top, Metrics.Spacing.xs)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func waiting(_ words: String) -> some View {
        if review.failure == nil {
            ShimmerText(text: Text(words))
        } else {
            Text(words).foregroundStyle(Palette.muted)
        }
    }

    private func step(_ language: String) -> some View {
        HStack(spacing: Metrics.Spacing.xs) {
            Glyph(.arrowDown, size: Metrics.pieSmall).accessibilityHidden(true)
            Text(language)
        }
        .font(.meta).foregroundStyle(Palette.muted)
    }

    /// Whether it still says what he wrote. Its line is there from the start.
    private func verdict(of bubble: ComposerBubble, isReady: Bool) -> some View {
        ZStack {
            if let differs = bubble.differs, isReady {
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                    Glyph(.alert, size: Metrics.pie).foregroundStyle(Palette.flag)
                        .alignmentGuide(.firstTextBaseline) { $0[.bottom] - Metrics.Spacing.xs }
                    Text(differs).foregroundStyle(Palette.fg).multilineTextAlignment(.leading)
                }
                .transition(Motion.lands)
            } else if isReady {
                HStack(spacing: Metrics.Spacing.s) {
                    Glyph(.tick, size: Metrics.pie).foregroundStyle(Palette.ok)
                    Text("Says the same").foregroundStyle(Palette.muted)
                }
                .transition(Motion.lands)
            } else {
                Text("Says the same").hidden()
            }
        }
        .font(.line)
    }

    private func failed(_ why: String) -> some View {
        VStack(spacing: Metrics.Spacing.xs) {
            Text("Not translated").font(.lineStrong).foregroundStyle(Palette.fg)
            Text(why).font(.line).foregroundStyle(Palette.muted)
        }
        .transition(Motion.appears)
        .accessibilityElement(children: .combine)
    }

    private var keys: some View {
        HStack(spacing: Metrics.Spacing.m) {
            Button(action: review.edit) { Text(GlanceCopy.edit).frame(maxWidth: .infinity) }
                .buttonStyle(DraftPill(isLarge: true))
            if review.failure == nil {
                Button(action: review.confirm) {
                    Text(review.isDraft ? GlanceCopy.done : GlanceCopy.send).frame(maxWidth: .infinity)
                }
                .buttonStyle(DraftPill(filled: review.look, isLarge: true))
                .disabled(!review.isReady)
                .accessibilityIdentifier(AID.sendTranslation)
            } else {
                Button(action: review.retry) { Text(PhoneCopy.tryAgain).frame(maxWidth: .infinity) }
                    .buttonStyle(DraftPill(isLarge: true))
            }
        }
        .frame(maxWidth: Metrics.cardReadingWidth)
        .padding(.horizontal, Metrics.Spacing.l).padding(.bottom, Metrics.Spacing.s)
    }
}
