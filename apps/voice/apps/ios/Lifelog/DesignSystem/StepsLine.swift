import SwiftUI

/// What Life is doing for his ask, one line: "Looking at your calendar" (the verb muted, its object bright, a muted
/// spinner), or the thinking mark and "Thinking…".
struct StepsLine: View {
    var verb: String?
    var what = ""

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            if let verb {
                Spinner(size: .small).foregroundStyle(Palette.muted)
                // The verb is muted and its object bright; the shimmer sweeps the verb.
                HStack(spacing: Metrics.Spacing.xs) {
                    ShimmerText(text: Text(verb))
                    Text(what).foregroundStyle(Palette.fg).fontWeight(.semibold).contentTransition(.opacity)
                }
                .font(.line)
            } else {
                ThinkingMark()
                ShimmerText(text: Text(UICopy.thinking)).font(.line)
            }
        }
        .faces(verb ?? "")
        .motion(Motion.standard, value: what)
    }
}
