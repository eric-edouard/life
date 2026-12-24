import LifeAppWire
import SwiftUI

/// One node's line between its port and this Mac. It always runs the way things move: in from a source, out to Life's parts.
struct FlowLine: Shape {
    let from, to: CGPoint

    func path(in _: CGRect) -> Path {
        var path = Path()
        path.move(to: from)
        let middle = (from.x + to.x) / 2
        path.addCurve(
            to: to, control1: CGPoint(x: middle, y: from.y), control2: CGPoint(x: middle, y: to.y))
        return path
    }
}

/// Something that really arrived, on its way in.
struct Arrival: Identifiable, Equatable {
    let id = UUID()
    let source: String
    let start = Date()
    static let duration = 2.6
}

struct OverviewMap: View {
    let state: OverviewState
    let arrivals: [Arrival]
    @Binding var selected: String?
    /// What stands in the map's place; turning nil draws the lines out of this Mac.
    let notice: OverviewNotice?
    let press: () -> Void
    @Environment(\.accessibilityReduceMotion) private var still
    @State private var hovered: String?

    private var isOpen: Bool { notice == nil }

    var body: some View {
        GeometryReader { space in
            let layout = OverviewLayout(state: state, size: space.size)
            ZStack {
                ForEach(Array((state.sources + state.life).enumerated()), id: \.element.id) { index, node in
                    line(node, index: index, layout: layout)
                }
                arriving(layout)
                // While there is no map, the mark and its words sit in the middle of the window; then the mark
                // glides to the middle of the map.
                VStack(spacing: Brand.Spacing.xl) {
                    hub
                    if let notice {
                        words(of: notice).fixedSize().transition(.opacity)
                    }
                }
                .position(layout.centre)
                ForEach(state.sources) { node in
                    row(node, isSource: true)
                        .position(x: OverviewLayout.column / 2, y: layout.left[node.id] ?? 0)
                }
                ForEach(state.life) { node in
                    row(node, isSource: false)
                        .position(
                            x: space.size.width - OverviewLayout.lifeColumn / 2, y: layout.right[node.id] ?? 0)
                }
            }
        }
    }

    /// Setup's last page, or why there is no map, under the same mark the map opens out of.
    private func words(of notice: OverviewNotice) -> some View {
        VStack(spacing: Brand.Spacing.s) {
            Text(notice.title).font(Brand.sans(30, Brand.Weight.semibold)).tracking(-0.6)
            Text(notice.detail)
                .font(Brand.sans(Brand.TextSize.body)).foregroundStyle(Brand.muted)
            if let button = notice.button {
                Button(button, action: press).buttonStyle(CreamButton()).padding(.top, Brand.Spacing.l)
            }
        }
    }

    /// This Mac: its panel holds what Life runs on.
    private var hub: some View {
        Button {
            toggle(state.computer)
        } label: {
            Image(nsImage: Brand.lifeL)
                .renderingMode(.template).resizable().scaledToFit().accessibilityHidden(true)
                .frame(width: OverviewLayout.hubMark, height: OverviewLayout.hubMark)
                .foregroundStyle(Brand.on)
                .frame(width: OverviewLayout.hub, height: OverviewLayout.hub)
                .background(
                    Brand.fg.opacity(hovered == state.computer.id ? 0.9 : 1),
                    in: RoundedRectangle(cornerRadius: Brand.panel, style: .continuous)
                )
                .contentShape(RoundedRectangle(cornerRadius: Brand.panel, style: .continuous))
        }
        .buttonStyle(.plain)
        .onHover { hover(state.computer, $0) }
        .allowsHitTesting(isOpen)
        .overlay(alignment: .bottom) {
            Text(state.computer.name).font(Brand.sans(Brand.TextSize.line, Brand.Weight.semibold))
                .fixedSize()
                .offset(y: 28)
                .opacity(isOpen ? 1 : 0)
                .accessibilityHidden(true)
        }
        .accessibilityLabel(
            isOpen ? "\(state.computer.name), \(state.computer.status)" : state.computer.name
        )
        .accessibilityIdentifier("node.\(state.computer.id)")
    }

    private func toggle(_ node: OverviewState.Node) {
        withAnimation(still ? Brand.Motion.fast : .smooth(duration: 0.42)) {
            selected = selected == node.id ? nil : node.id
        }
    }

    private func hover(_ node: OverviewState.Node, _ isOver: Bool) {
        hovered = isOver ? node.id : hovered == node.id ? nil : hovered
    }

    private func isDimmed(_ node: OverviewState.Node) -> Bool { selected != nil && selected != node.id }
    /// The panel covers the far side, so that side leaves.
    private func isCovered(isSource: Bool) -> Bool {
        guard let selected else { return false }
        return state.opensOverLife(selected) != isSource
    }

    private func row(_ node: OverviewState.Node, isSource: Bool) -> some View {
        let isOff = node.health == .off
        let height = isSource ? OverviewLayout.row : OverviewLayout.row * 1.7
        return Button {
            toggle(node)
        } label: {
            HStack(spacing: Brand.Spacing.row) {
                if !isSource { port(node) }
                icon(node)
                if isSource {
                    Text(node.name).lineLimit(OverviewLayout.rowLines)
                    Spacer(minLength: Brand.Spacing.s)
                    Text(node.line).monospacedDigit().contentTransition(.numericText())
                        .font(Brand.sans(Brand.FontSize.small))
                        .foregroundStyle(node.health == .broken ? Brand.flag : Brand.muted)
                    port(node)
                } else {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(node.name).lineLimit(OverviewLayout.rowLines)
                        Text(node.line).monospacedDigit().contentTransition(.numericText()).lineLimit(
                            OverviewLayout.rowLines
                        )
                        .font(Brand.sans(Brand.FontSize.caption))
                        .foregroundStyle(node.health == .broken ? Brand.flag : Brand.muted)
                    }
                    Spacer(minLength: 0)
                }
            }
            .font(Brand.sans(Brand.TextSize.line, selected == node.id ? Brand.Weight.semibold : Brand.Weight.regular))
            .foregroundStyle(isOff ? Brand.muted : Brand.fg)
            .padding(isSource ? .leading : .trailing, Brand.Spacing.s)
            .frame(width: (isSource ? OverviewLayout.column : OverviewLayout.lifeColumn) + 4, height: height)
            .background {
                RoundedRectangle(cornerRadius: Brand.Radius.compact, style: .continuous)
                    .fill(Brand.fg.opacity(selected == node.id ? 0.1 : hovered == node.id ? 0.06 : 0))
                    .padding(isSource ? .trailing : .leading, 14)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { hover(node, $0) }
        .opacity(!isOpen || isCovered(isSource: isSource) ? 0 : isDimmed(node) ? 0.45 : 1)
        .allowsHitTesting(isOpen && !isCovered(isSource: isSource))
        .accessibilityHidden(!isOpen || isCovered(isSource: isSource))
        .accessibilityLabel("\(node.name), \(node.status)").accessibilityValue(node.line)
        .accessibilityIdentifier("node.\(node.id)")
    }

    private func icon(_ node: OverviewState.Node) -> some View {
        OverviewIcon(name: node.icon, size: Brand.Size.compactIntegrationIcon).font(.system(size: 15, weight: .medium))
            .frame(width: OverviewLayout.icon, height: OverviewLayout.icon)
            .saturation(node.health == .off ? 0 : 1)
            .opacity(node.health == .off ? 0.5 : 1)
    }

    private func port(_ node: OverviewState.Node) -> some View {
        Circle()
            .fill(node.health == .off ? Color.clear : Self.colour(node.health))
            .overlay { if node.health == .off { Circle().strokeBorder(Brand.faint, lineWidth: 1.2) } }
            .frame(width: OverviewLayout.port, height: OverviewLayout.port)
    }

    static func colour(_ health: OverviewState.Health) -> Color {
        switch health {
        case .ok: Brand.ok
        case .off, .unknown: Brand.faint
        case .connecting: Brand.ai
        case .broken: Brand.flag
        }
    }

    private func ends(_ node: OverviewState.Node, _ layout: OverviewLayout) -> (CGPoint, CGPoint)? {
        guard let port = layout.port(node.id) else { return nil }
        let isSource = state.isSource(node.id)
        let half = OverviewLayout.hub / 2
        let edge = CGPoint(x: layout.centre.x + (isSource ? -half : half), y: layout.centre.y)
        let start = CGPoint(x: port.x + (isSource ? 10 : -10), y: port.y)
        return isSource ? (start, edge) : (edge, start)
    }

    @ViewBuilder
    private func line(_ node: OverviewState.Node, index: Int, layout: OverviewLayout) -> some View {
        if let (from, to) = ends(node, layout) {
            let isSource = state.isSource(node.id)
            let isLit = selected == node.id || hovered == node.id
            let weight = 1.2 + min(1.8, log10(Double(node.arrived) + 1) * 0.6)
            // Out of this Mac when the map opens; a broken line stops short of it.
            let whole = node.health == .broken ? 0.34 : 1
            FlowLine(from: from, to: to)
                .trim(from: isOpen || !isSource ? 0 : 1, to: isOpen ? whole : isSource ? 1 : 0)
                .stroke(
                    node.health == .broken ? Brand.flag : Brand.fg,
                    style: StrokeStyle(
                        lineWidth: isLit ? weight + 0.6 : weight, lineCap: .round,
                        dash: node.health == .off ? [1, 6] : [])
                )
                .opacity(
                    isCovered(isSource: isSource)
                        ? 0
                        : node.health == .broken || isLit
                            ? 0.9 : isDimmed(node) ? 0.07 : node.health == .off ? 0.22 : 0.2
                )
                .animation(still ? nil : .smooth(duration: 0.9).delay(Double(index) * 0.025), value: isOpen)
                .animation(Brand.Motion.fast, value: hovered)
        }
    }

    /// The dots: drawn only while something is on its way, so a quiet map costs nothing.
    private func arriving(_ layout: OverviewLayout) -> some View {
        TimelineView(.animation(paused: arrivals.isEmpty || still)) { clock in
            Canvas { canvas, _ in
                for arrival in arrivals {
                    guard let source = state.sources.first(where: { $0.id == arrival.source }),
                        let memory = state.life.first, let into = ends(source, layout), let out = ends(memory, layout)
                    else { continue }
                    let t = clock.date.timeIntervalSince(arrival.start) / Arrival.duration
                    guard t >= 0, t < 1 else { continue }
                    let isIn = t < 0.55
                    if !isIn, selected != nil { continue }
                    let part = isIn ? t / 0.55 : (t - 0.55) / 0.45
                    let eased = part * part * (3 - 2 * part)
                    let path = FlowLine(from: isIn ? into.0 : out.0, to: isIn ? into.1 : out.1).path(in: .zero)
                    let tail = path.trimmedPath(from: max(0, eased - 0.16), to: max(0.001, eased))
                    let shown = min(1, min(part, 1 - part) * 10)
                    canvas.opacity = shown
                    canvas.stroke(tail, with: .color(Brand.ok), style: StrokeStyle(lineWidth: 2.4, lineCap: .round))
                    if let head = tail.currentPoint {
                        canvas.fill(
                            Path(ellipseIn: CGRect(x: head.x - 4, y: head.y - 4, width: 8, height: 8)),
                            with: .color(Brand.ok))
                    }
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
