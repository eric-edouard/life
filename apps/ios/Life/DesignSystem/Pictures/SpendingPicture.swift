import LifeNavigation
import LifeSettingsMeta
import LifeUI
import LifeWire
import SwiftUI

/// The month's dollars adding up to today, dotted on to about where the month ends, under his limit. A new limit moves
/// the line and the scale under it.
struct SpendingPicture: View {
    let spending: MonthSpending
    /// Nil: no limit, or unknown.
    let limit: Double?
    @State private var width: CGFloat = 0

    /// The dollars at the top of the picture.
    private var top: Double {
        max(limit ?? max(spending.end ?? spending.spent, 10) * 1.6, spending.end ?? 0, spending.spent, 1)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ZStack(alignment: .bottom) {
                SpendingArea(spending: spending, top: top).fill(Palette.fg)
                if let end = spending.end, spending.today < spending.days {
                    SpendingAhead(spending: spending, end: end, top: top)
                        .stroke(
                            Palette.fg,
                            style: StrokeStyle(
                                lineWidth: Metrics.Spacing.xs, lineCap: .round, dash: [1, Metrics.Spacing.row]))
                }
            }
            .frame(height: height)
            .overlay(alignment: .top) {
                if let limit {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text("Limit \(ModelSpending.Amount.dollars(limit).short)").font(.lineStrong)
                            .foregroundStyle(Palette.flag).frame(maxWidth: .infinity, alignment: .leading)
                        Capsule().fill(Palette.flag).frame(height: Metrics.Spacing.xs)
                    }
                    // Its foot on the limit's height, the words over it.
                    .alignmentGuide(.top) { [height, top] in $0[.bottom] - height * (1 - limit / top) }
                }
            }
            .padding(.top, limit == nil ? Metrics.Spacing.zero : Metrics.Spacing.xl)
            days
        }
        .motion(Motion.morph, value: limit)
        .onGeometryChange(for: CGFloat.self) {
            $0.size.width
        } action: {
            width = $0
        }
    }

    private var height: CGFloat { Metrics.Settings.spending }

    /// The first day, today under where the spending stops, the last day; the ones today would cover are left out.
    private var days: some View {
        let share = Double(spending.today) / Double(max(1, spending.days))
        return ZStack(alignment: .leading) {
            HStack {
                Text("1").opacity(share > 0.2 ? 1 : 0)
                Spacer(minLength: 0)
                Text("\(spending.days)").opacity(share < 0.8 ? 1 : 0)
            }
            Text("Today").fixedSize()
                .alignmentGuide(.leading) { [width] words in
                    -min(max(0, width * share - words.width / 2), max(0, width - words.width))
                }
        }
        .font(.line).foregroundStyle(Palette.muted)
    }
}

/// Where a day's dollars sit: the month's first day at the left, its last at the right, no dollars at the bottom.
nonisolated private func spot(day: Int, dollars: Double, of days: Int, top: Double, in rect: CGRect) -> CGPoint {
    CGPoint(
        x: rect.minX + rect.width * CGFloat(day) / CGFloat(max(1, days)),
        y: rect.maxY - rect.height * CGFloat(min(1, dollars / top)))
}

nonisolated private struct SpendingArea: Shape {
    let spending: MonthSpending
    var top: Double
    var animatableData: Double {
        get { top }
        set { top = newValue }
    }

    func path(in rect: CGRect) -> Path {
        Path { path in
            path.move(to: CGPoint(x: rect.minX, y: rect.maxY))
            let ends =
                spending.points.filter { $0.day < spending.today }.map { ($0.day, $0.total) }
                + [(spending.today, spending.spent)]
            for (day, total) in ends {
                path.addLine(to: spot(day: day, dollars: total, of: spending.days, top: top, in: rect))
            }
            path.addLine(to: spot(day: spending.today, dollars: 0, of: spending.days, top: top, in: rect))
            path.closeSubpath()
        }
    }
}

nonisolated private struct SpendingAhead: Shape {
    let spending: MonthSpending
    let end: Double
    var top: Double
    var animatableData: Double {
        get { top }
        set { top = newValue }
    }

    func path(in rect: CGRect) -> Path {
        Path { path in
            path.move(to: spot(day: spending.today, dollars: spending.spent, of: spending.days, top: top, in: rect))
            path.addLine(to: spot(day: spending.days, dollars: end, of: spending.days, top: top, in: rect))
        }
    }
}
