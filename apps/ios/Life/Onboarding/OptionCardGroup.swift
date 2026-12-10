import LifeWire
import LifeUI
import SwiftUI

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
