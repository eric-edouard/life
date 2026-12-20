import LifeAppCore
import SwiftUI

/// The page's foot (the design's `.foot`): Back, one dot per live step with the current one longer, and the one cream
/// answer.
struct SetupFoot: View {
    let setup: Setup
    let answer: String?
    var isAnswerOn = true
    let act: () -> Void

    var body: some View {
        HStack(spacing: Brand.Spacing.m) {
            if setup.canGoBack { back.disabled(setup.startingBackup || setup.sourceProgress != nil || setup.isAIBusy) }
            HStack(spacing: Brand.Spacing.compact) {
                ForEach(setup.live, id: \.self) { step in
                    Brand.pill
                        .fill(step == setup.step ? Brand.fg : Brand.tint)
                        .frame(
                            width: step == setup.step ? Brand.Size.progressCurrentWidth : Brand.Size.progressDot,
                            height: Brand.Size.progressDot)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .animation(Brand.Motion.standard, value: setup.step)
            if setup.step == .sources && setup.hasFreshTickedSources {
                Chip(words: "Skip for now") { setup.skipSources() }
                    .disabled(setup.sourceProgress != nil)
            }
            if let answer {
                Button(answer, action: act).buttonStyle(CreamButton()).disabled(!isAnswerOn)
            }
        }
        .padding(.top, Brand.Spacing.m)
    }

    /// A step back: a circle of cream at a tenth, its chevron alone.
    private var back: some View {
        Button {
            setup.back()
        } label: {
            Image(systemName: "chevron.left")
                .font(Brand.system(size: Brand.TextSize.body, weight: .semibold))
                .frame(width: Brand.Size.tapTarget, height: Brand.Size.tapTarget)
                .background(Brand.tint, in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Back")
    }
}
