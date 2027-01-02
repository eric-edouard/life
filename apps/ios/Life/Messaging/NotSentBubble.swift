import LifeMessaging
import LifeUI
import SwiftUI

/// His bubble that did not go (§10.5, D17), kept in its place on the chat page at 70% with a small `flag` mark at its
/// side. Not sent: the exact reason under it, "Try again" (never automatic, not there when it can't work) and "Delete". The later bubbles of a stopped run
/// stay dashed, each marked "Not sent" (the first one's Try again sends them all). May have gone: no retry, only a way
/// to check in the chat's own app.
struct NotSentBubble: View {
    enum Outcome: Equatable {
        /// `line` as Life said it ("Not sent: …", `LifeActions.notSentLine`).
        case notSent(line: String)
        /// A later bubble of a stopped run: the run's Try again sends it.
        case restOfRun
        /// "May have gone: check <app>", opened in it.
        case mayHaveGone(app: String, open: URL?)
    }

    let text: String
    let outcome: Outcome
    var look: ChatLook = .of(nil)
    var isRetrying = false
    /// Off while Life or the chat's network is out of reach (nothing is queued).
    var canRetry = true
    /// The same words can't go again: only Delete is left.
    var isFinal = false
    /// What lifts the refusal, beside the line that says why.
    var recovery: SendRecovery?
    var delete: () -> Void = {}
    var retry: () -> Void = {}

    var body: some View {
        VStack(alignment: .trailing, spacing: Metrics.Spacing.xs) {
            HStack(alignment: .center, spacing: Metrics.Spacing.s) {
                Spacer(minLength: 0)
                Glyph(.alert, size: Metrics.Chat.badge).foregroundStyle(Palette.flag)
                    .accessibilityHidden(true)
                MessageBubble(
                    tone: outcome == .restOfRun ? .washed : .sent, look: look, isDashed: outcome == .restOfRun
                ) { Text(text) }
                .stands(as: "bubble: \(text)")
                .font(.body15)
                .opacity(Metrics.Opacity.notSent)
                .fixedSize(horizontal: false, vertical: true)
            }
            .messageSide(isMine: true)
            under
        }
        .padding(.bottom, Metrics.Spacing.xs)
        .accessibilityElement(children: .contain)
        .motion(Motion.standard, value: isRetrying)
    }

    @ViewBuilder private var under: some View {
        switch outcome {
        case .notSent(let line):
            VStack(alignment: .trailing, spacing: Metrics.Spacing.xs) {
                HStack(spacing: Metrics.Spacing.s) {
                    Text(line).font(.meta).foregroundStyle(Palette.flag).multilineTextAlignment(.trailing)
                        .fixedSize(horizontal: false, vertical: true)
                    if let recovery { SendRecoveryButton(recovery: recovery) }
                }
                if isRetrying {
                    Spinner(size: .small)
                } else {
                    HStack(spacing: Metrics.Spacing.s) {
                        QuietChip("Delete", action: delete)
                        if !isFinal { QuietChip(PhoneCopy.tryAgain, action: retry).disabled(!canRetry) }
                    }
                }
            }
        case .restOfRun:
            Text(GlanceCopy.notSent).font(.meta).foregroundStyle(Palette.flag)
        case .mayHaveGone(let app, let open):
            VStack(alignment: .trailing, spacing: Metrics.Spacing.zero) {
                Text("May have gone: check \(app)").font(.meta).foregroundStyle(Palette.flag)
                if let open { OpenInAppLink("Open \(app)", url: open) }
            }
        }
    }
}
