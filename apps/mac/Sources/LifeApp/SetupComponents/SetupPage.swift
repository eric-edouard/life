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
    let act: () -> Void
    @ViewBuilder let parts: Parts

    var body: some View {
        VStack(spacing: Brand.Spacing.none) {
            ScrollView {
                VStack(alignment: .leading, spacing: Brand.Spacing.iconText) { parts }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.bottom, Brand.Spacing.m)
            }
            .scrollIndicators(.hidden)
            SetupFoot(setup: setup, answer: answer, isAnswerOn: isAnswerOn, act: act)
        }
        .padding(.top, Brand.Spacing.s)
        .padding(.horizontal, Brand.Spacing.pageGutter)
        .padding(.bottom, Brand.Spacing.pageBottom)
    }
}
