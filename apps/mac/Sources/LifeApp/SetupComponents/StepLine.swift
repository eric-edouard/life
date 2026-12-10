import SwiftUI

/// One line of steps run in order (the design's `.steps li`): its number in a disc, a tick once it ran, the ink disc with
/// a spinner and how long while it runs, the flag on one that failed.
struct StepLine: View {
    enum State { case done, now, failed, later }
    let number: Int
    let words: String
    var wait: String?
    let state: State

    var body: some View {
        HStack(spacing: Brand.Spacing.m) {
            Circle()
                .fill(
                    state == .done ? Brand.ok : state == .now ? Brand.fg : state == .failed ? Brand.flag : Brand.glass
                )
                .frame(width: Brand.Size.stepBadge, height: Brand.Size.stepBadge)
                .overlay {
                    Text(state == .done ? "✓" : state == .failed ? "!" : "\(number)")
                        .font(Brand.sans(Brand.FontSize.smallChip, Brand.Weight.bold))
                        .foregroundStyle(state == .later ? Brand.fg : Brand.on)
                }
            Text(words).font(Brand.sans(Brand.TextSize.body)).foregroundStyle(state == .done ? Brand.muted : Brand.fg)
            Spacer(minLength: Brand.Size.none)
            if state == .now {
                HStack(spacing: Brand.Spacing.compact) {
                    Spinner()
                    if let wait { Text(wait).font(Brand.sans(Brand.TextSize.heading)).foregroundStyle(Brand.muted) }
                }
            }
        }
        .animation(Brand.Motion.fast, value: state)
    }
}
