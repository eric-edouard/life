import LifeNavigation
import LifeUI
import SwiftUI

/// What Life reads flowing into his computer, and what flows out of it: the thicker the line, the more it carries.
struct DataSharingMap: View {
    /// What Life reads now; when nothing is on, some it could read, grey and without a line.
    let sources: [DataSource]
    let recipients: [DataRecipient]
    let openSources: () -> Void
    let open: (DataRecipient) -> Void
    @Environment(\.dynamicTypeSize) private var size

    /// Recipients side by side, then on two rows, before their names no longer fit.
    private static let oneRow = 5
    private static let twoRows = 8

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            if !sources.isEmpty { inflow }
            LaptopPicture(screen: .memory).frame(width: Metrics.Settings.mapLaptop)
            Text("Memory stored here").font(.lineStrong).foregroundStyle(Palette.fg)
                .padding(.top, Metrics.Spacing.s)
            if size > .large || recipients.count > Self.twoRows { list } else { discs }
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: In

    private var inflow: some View {
        let rows = DataSource.mapRows(sources.count)
        let isAnyOn = sources.contains(where: \.isOn)
        return Button(action: openSources) {
            VStack(spacing: Metrics.Spacing.zero) {
                IconRows(rows: rows, step: Metrics.Settings.mapIcon + Metrics.Spacing.s) {
                    ForEach(sources) { SourceIcon(source: $0, size: Metrics.Settings.mapIcon) }
                }
                inflowLines(Array(sources.suffix(rows.last ?? 0)))
            }
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            "Data sources: \(isAnyOn ? sources.map(\.name).formatted(.list(type: .and)) : "none on")"
        )
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(.default, openSources)
    }

    /// One line from each icon of the last row, all meeting above the computer. The rows over it are one block with
    /// it: a line each would only run behind the icons.
    private func inflowLines(_ last: [DataSource]) -> some View {
        Canvas { context, size in
            let middle: CGFloat = size.width / 2
            for (index, source) in last.enumerated() where source.isOn {
                let x: CGFloat = size.width / CGFloat(last.count) * (CGFloat(index) + 0.5)
                let line: Path = Self.curve(from: CGPoint(x: x, y: 4), to: CGPoint(x: middle, y: size.height))
                let strength: Double = source.isHidden ? 0.25 : 0.7
                context.stroke(
                    line, with: .color(ProductTile.color(source.product).opacity(strength)),
                    style: StrokeStyle(lineWidth: Metrics.Settings.mapLine, lineCap: .round))
            }
        }
        .frame(height: Metrics.Settings.mapInflow)
    }

    // MARK: Out

    private var discs: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            Canvas { context, size in
                let middle: CGFloat = size.width / 2
                for (index, recipient) in recipients.enumerated() {
                    let x: CGFloat = size.width / CGFloat(recipients.count) * (CGFloat(index) + 0.5)
                    let line: Path = Self.curve(from: CGPoint(x: middle, y: 0), to: CGPoint(x: x, y: size.height))
                    context.stroke(
                        line, with: .color(ProductTile.color(recipient.product)),
                        style: StrokeStyle(lineWidth: recipient.flow, lineCap: .butt))
                }
            }
            .frame(height: Metrics.Settings.mapOutflow)
            .padding(.top, Metrics.Spacing.xs)
            .accessibilityHidden(true)
            RecipientRows(
                isStaggered: recipients.count > Self.oneRow, widest: Metrics.Settings.mapName, gap: Metrics.Spacing.m,
                margin: Metrics.gutter
            ) {
                ForEach(recipients) { recipient in
                    // Its line's last stretch, down to a disc of the second row.
                    Rectangle().fill(ProductTile.color(recipient.product)).frame(width: recipient.flow).zIndex(-1)
                        .accessibilityHidden(true)
                    disc(recipient)
                }
            }
        }
    }

    private func disc(_ recipient: DataRecipient) -> some View {
        Button {
            open(recipient)
        } label: {
            VStack(spacing: Metrics.Spacing.xs) {
                ProductTile(
                    product: recipient.product, name: recipient.name, size: Metrics.Settings.mapDisc, isRound: true)
                // A line a word at most, so a long one shrinks a little rather than break in two.
                Text(recipient.name).font(.heading).foregroundStyle(Palette.fg)
                    .lineLimit(recipient.name.split(separator: " ").count).minimumScaleFactor(0.75)
                Text(recipient.gets).font(.meta).foregroundStyle(Palette.muted)
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, Metrics.Spacing.optical)
            .frame(maxWidth: .infinity)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.96))
    }

    /// The same recipients as rows, when their names no longer fit under the lines.
    private var list: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            ForEach(recipients) { recipient in
                HStack(spacing: Metrics.Spacing.m) {
                    ProductTile(
                        product: recipient.product, name: recipient.name, size: Metrics.tapTarget, isRound: true)
                    SettingsRowButton(title: recipient.name, detail: recipient.gets) { open(recipient) }
                }
            }
        }
        .padding(.top, Metrics.Spacing.l)
    }

    /// Straight down out of one end and into the other, so lines that meet run into each other.
    private static func curve(from: CGPoint, to: CGPoint) -> Path {
        let drop: CGFloat = to.y - from.y
        var path = Path()
        path.move(to: from)
        path.addCurve(
            to: to, control1: CGPoint(x: from.x, y: from.y + drop * 0.6),
            control2: CGPoint(x: to.x, y: from.y + drop * 0.4))
        return path
    }
}

/// The map's icons on rows of these counts, one column width for all: a shorter row sits in the middle.
private struct IconRows: Layout {
    let rows: [Int]
    /// From one row's top to the next.
    let step: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let icon: CGSize = subviews.first?.sizeThatFits(.unspecified) ?? .zero
        let width: CGFloat = proposal.width ?? icon.width * CGFloat(rows.last ?? 0)
        return CGSize(width: width, height: icon.height + step * CGFloat(max(0, rows.count - 1)))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let column: CGFloat = bounds.width / CGFloat(max(1, rows.last ?? 1))
        var next = 0
        for (row, count) in rows.enumerated() {
            let start: CGFloat = bounds.midX - column * CGFloat(count) / 2
            let y: CGFloat = bounds.minY + step * CGFloat(row)
            for place in 0..<count where next < subviews.count {
                let x: CGFloat = start + column * (CGFloat(place) + 0.5)
                subviews[next].place(at: CGPoint(x: x, y: y), anchor: .top, proposal: .unspecified)
                next += 1
            }
        }
    }
}

/// Each recipient under the end of its line, as a stem then its disc and words. Staggered, every other one drops to a
/// second row, so each has room for its words.
private struct RecipientRows: Layout {
    let isStaggered: Bool
    /// The widest a recipient's words go on two rows, the room between them, and the page's margin.
    let widest: CGFloat
    let gap: CGFloat
    let margin: CGFloat

    private struct Plan {
        var widths: [CGFloat] = []
        var drop: CGFloat = 0
        var height: CGFloat = 0
    }

    private func isLower(_ index: Int) -> Bool { isStaggered && !index.isMultiple(of: 2) }

    private func plan(_ subviews: Subviews, in width: CGFloat) -> Plan {
        let count = subviews.count / 2
        guard count > 0 else { return Plan() }
        let column: CGFloat = width / CGFloat(count)
        var plan = Plan()
        var (upper, lower): (CGFloat, CGFloat) = (0, 0)
        for index in 0..<count {
            // Clear of the stems beside it, and no further past the page's edge than its margin allows.
            let edge: CGFloat = min(column * (CGFloat(index) + 0.5), width - column * (CGFloat(index) + 0.5))
            let own: CGFloat =
                isStaggered
                ? min(widest, column * 2 - gap, edge * 2 + margin) : column
            plan.widths.append(own)
            let height: CGFloat = subviews[index * 2 + 1].sizeThatFits(ProposedViewSize(width: own, height: nil)).height
            if isLower(index) { lower = max(lower, height) } else { upper = max(upper, height) }
        }
        plan.drop = isStaggered ? upper + gap : 0
        plan.height = max(upper, plan.drop + lower)
        return plan
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width: CGFloat = proposal.replacingUnspecifiedDimensions().width
        return CGSize(width: width, height: plan(subviews, in: width).height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let plan = plan(subviews, in: bounds.width)
        let column: CGFloat = bounds.width / CGFloat(max(1, plan.widths.count))
        for (index, width) in plan.widths.enumerated() {
            let x: CGFloat = bounds.minX + column * (CGFloat(index) + 0.5)
            let drop: CGFloat = isLower(index) ? plan.drop : 0
            subviews[index * 2].place(
                at: CGPoint(x: x, y: bounds.minY), anchor: .top, proposal: ProposedViewSize(width: nil, height: drop))
            subviews[index * 2 + 1].place(
                at: CGPoint(x: x, y: bounds.minY + drop), anchor: .top,
                proposal: ProposedViewSize(width: width, height: nil))
        }
    }
}

extension DataRecipient {
    /// How wide its line is drawn: what it gets, by eye, never a measure.
    fileprivate var flow: CGFloat {
        switch kind {
        case .ai: buildsMemory ? (runsAgents ? 12 : 10) : 7
        case .someAgents: 4
        case .microsoft: 3
        case .apple, .developer: 2
        }
    }
}
