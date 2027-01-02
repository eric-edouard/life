import LifeSettingsMeta
import LifeNavigation
import LifeUI
import SwiftUI

/// What Life reads flowing into his computer, and what flows out of it: the thicker the line, the more it carries.
struct DataSharingMap: View {
    /// What Life reads now; when nothing is on, some it could read, grey and without a line.
    let sources: [DataSource]
    let recipients: [DataRecipient]
    let openSources: (String) -> Void
    let open: (DataRecipient, String) -> Void
    @State private var zoomScope = UUID()
    @Environment(\.dynamicTypeSize) private var size

    /// Recipients side by side, then on two rows, before their names no longer fit.
    private static let across = 6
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
        let isAnyOn = sources.contains(where: \.isOn)
        let names = sources.map { $0.isHidden ? "\($0.name) (hidden)" : $0.name }
        let shown = Array(sources.prefix(Self.across))
        let more = sources.count - shown.count
        let source = zoomID(zoomScope, "sources")
        return Button {
            openSources(source)
        } label: {
            HStack(spacing: Metrics.Spacing.zero) {
                ForEach(shown) {
                    SourceIcon(source: $0, size: Metrics.Settings.mapIcon).frame(maxWidth: .infinity)
                }
                if more > 0 {
                    Text("+\(more)").font(.lineStrong).foregroundStyle(Palette.muted).frame(maxWidth: .infinity)
                }
            }
            .padding(.bottom, Metrics.Settings.mapInflow)
            .background { inflowLines(shown, cells: shown.count + (more > 0 ? 1 : 0)) }
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Data sources: \(isAnyOn ? names.formatted(.list(type: .and)) : "none on")")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(.default) { openSources(source) }
        .pageZoomSource(source)
    }

    /// One line from under each icon, in its colour, all meeting above the computer.
    private func inflowLines(_ shown: [DataSource], cells: Int) -> some View {
        Canvas { context, size in
            let top: CGFloat = Metrics.Settings.mapIcon + 4
            for (column, source) in shown.enumerated() where source.isOn {
                let x: CGFloat = size.width / CGFloat(cells) * (CGFloat(column) + 0.5)
                var line = Path()
                line.move(to: CGPoint(x: x, y: top))
                Self.curve(&line, from: CGPoint(x: x, y: top), to: CGPoint(x: size.width / 2, y: size.height))
                let strength: Double = source.isHidden ? 0.25 : 0.7
                context.stroke(
                    line, with: .color(ProductTile.color(source.product).opacity(strength)),
                    style: StrokeStyle(lineWidth: Metrics.Settings.mapLine, lineCap: .round))
            }
        }
    }

    // MARK: Out

    private var discs: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            Canvas { context, size in
                let middle: CGFloat = size.width / 2
                for (index, recipient) in recipients.enumerated() {
                    let x: CGFloat = size.width / CGFloat(recipients.count) * (CGFloat(index) + 0.5)
                    var line = Path()
                    line.move(to: CGPoint(x: middle, y: 0))
                    Self.curve(&line, from: CGPoint(x: middle, y: 0), to: CGPoint(x: x, y: size.height))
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
        let source = zoomID(zoomScope, "recipient.\(recipient.id)")
        return Button {
            open(recipient, source)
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
        .pageZoomSource(source)
    }

    /// The same recipients as rows, when their names no longer fit under the lines.
    private var list: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            ForEach(recipients) { recipient in
                SettingsRowButton(
                    title: recipient.name, detail: recipient.gets,
                    tile: ProductTile(
                        product: recipient.product, name: recipient.name, size: Metrics.tapTarget, isRound: true),
                    zooming: { open(recipient, $0) }
                )
            }
        }
        .padding(.top, Metrics.Spacing.l)
    }

    /// Straight down out of one end and into the other, so lines that meet run into each other.
    private static func curve(_ line: inout Path, from: CGPoint, to: CGPoint) {
        let drop: CGFloat = to.y - from.y
        line.addCurve(
            to: to, control1: CGPoint(x: from.x, y: from.y + drop * 0.6),
            control2: CGPoint(x: to.x, y: from.y + drop * 0.4))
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
    var flow: CGFloat {
        switch kind {
        case .ai, .memoryAndSomeAgents: buildsMemory ? (runsAgents ? 12 : 10) : 7
        case .someAgents: 4
        case .microsoft: 3
        case .apple, .developer: 2
        }
    }
}
