import LifeAppCore
import SwiftUI

/// One step's page (the design's `.page`): padding 8/56/28, a scrolling body whose parts rise in one after another, and the
/// foot he answers at.
struct SetupPage<Parts: View>: View {
    let setup: Setup
    /// The one cream answer, when the step has one to give.
    let answer: String?
    /// Off while the answer can't be given yet (a name still being checked): drawn muted, not tappable.
    var isAnswerOn = true
    /// Cream by default; set false when another control on the page holds the one cream button.
    var isAnswerCream = true
    /// Optional quiet disclosure pinned directly above the footer so the user always reads it before committing.
    var footerNote: String?
    let act: () -> Void
    @ViewBuilder let parts: Parts

    var body: some View {
        VStack(spacing: Brand.Spacing.none) {
            ScrollView {
                VStack(alignment: .leading, spacing: Brand.Spacing.content) { parts }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.bottom, Brand.Spacing.l)
            }
            .scrollIndicators(.automatic)
            if setup.step == .sources, let feedback = setup.sourceFeedback {
                HStack(spacing: Brand.Spacing.s) {
                    HStack(spacing: Brand.Spacing.s) {
                        if setup.sourceProgress != nil { Spinner() }
                        Sentence(feedback)
                        Spacer()
                    }
                    .accessibilityElement(children: .combine)
                    if setup.isSigningInToGoogle {
                        Chip(words: "Cancel", small: true) { setup.cancelGoogleSignIn() }
                    }
                }
            }
            if let footerNote {
                PrivacyLine(footerNote)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, Brand.Spacing.xs)
            }
            SetupFoot(
                setup: setup, answer: answer, isAnswerOn: isAnswerOn, isAnswerCream: isAnswerCream, act: act)
        }
        .padding(.top, Brand.Spacing.s)
        .padding(.horizontal, Brand.Spacing.pageGutter)
        .padding(.bottom, Brand.Spacing.pageBottom)
    }
}
