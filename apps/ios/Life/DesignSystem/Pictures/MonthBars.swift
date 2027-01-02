import LifeNavigation
import LifeSettingsMeta
import LifeUI
import SwiftUI

/// Life's own use, month by month: the memory's bar in ink, the agents' in their colour, earlier months dimmed. A month
/// Life can't tell of is a question mark, never an empty one.
struct MonthBars: View {
    /// Oldest first, the last one now.
    let months: [AIMonth]

    var body: some View {
        let top = Double(months.flatMap { [$0.memory ?? 0, $0.agents ?? 0] }.max() ?? 0)
        HStack(alignment: .bottom, spacing: Metrics.Spacing.zero) {
            ForEach(months) { month in
                let isNow = month.id == months.last?.id
                VStack(spacing: Metrics.Spacing.s) {
                    HStack(alignment: .bottom, spacing: Metrics.Spacing.optical) {
                        bar(month.memory, of: top, color: Palette.fg)
                        bar(month.agents, of: top, color: Palette.ai)
                    }
                    .opacity(isNow ? 1 : Metrics.Opacity.dim)
                    .frame(height: Metrics.Settings.monthBars, alignment: .bottom)
                    Text(month.start, format: .dateTime.month(.abbreviated)).font(isNow ? .heading : .line)
                        .foregroundStyle(isNow ? Palette.fg : Palette.muted)
                        .accessibleLineLimit().minimumScaleFactor(0.7)
                }
                .frame(maxWidth: .infinity)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            months.map { month in
                "\(month.start.formatted(.dateTime.month(.wide))): memory \(AIMonth.words(month.memory)), agents \(AIMonth.words(month.agents))"
            }.joined(separator: ". "))
    }

    @ViewBuilder private func bar(_ tokens: Int?, of top: Double, color: Color) -> some View {
        if let tokens {
            let share = top > 0 ? Double(tokens) / top : 0
            UnevenRoundedRectangle(
                topLeadingRadius: Metrics.Spacing.xs, topTrailingRadius: Metrics.Spacing.xs, style: .continuous
            )
            .fill(color)
            .frame(
                width: Metrics.Settings.monthBar, height: max(Metrics.Spacing.tight, Metrics.Settings.monthBars * share)
            )
        } else {
            Text("?").font(.line).foregroundStyle(Palette.muted).frame(width: Metrics.Settings.monthBar)
        }
    }
}
