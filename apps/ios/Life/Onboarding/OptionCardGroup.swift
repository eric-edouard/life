import LifeWire
import LifeUI
import SwiftUI

/// One choice among a few, as option cards (App v4's `.opt`): a radio, the title, Life's pick on the first, its line.
struct OptionCardGroup: View {
    let options: [(title: String, line: String)]
    let chosen: Int
    let choose: (Int) -> Void
    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            ForEach(Array(options.enumerated()), id: \.offset) { i, option in
                OptionCard(
                    title: option.title, subtitle: option.line, isSelected: chosen == i,
                    badge: i == 0 ? GlanceCopy.lifeSPick : nil
                ) { choose(i) }
            }
        }
    }
}
