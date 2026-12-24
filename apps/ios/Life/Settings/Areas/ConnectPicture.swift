import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// What he connects on the left, Life on the right, and how far the line between them is.
struct ConnectPicture: View {
    let things: [(product: KnownProduct, name: String)]
    let link: ConnectLink

    var body: some View {
        HStack(spacing: Metrics.Spacing.l) {
            HStack(spacing: -Metrics.Spacing.l) {
                ForEach(things, id: \.name) { thing in
                    disc(thing.product, thing.name)
                        // The disc over another keeps the page's colour around it.
                        .background(Palette.bg, in: Circle().inset(by: -Metrics.Spacing.tight))
                }
            }
            ConnectLine(link: link).frame(width: Metrics.Settings.connectLine)
            disc(.life, "Life")
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, Metrics.Spacing.s)
        .accessibilityHidden(true)
    }

    private func disc(_ product: KnownProduct, _ name: String) -> some View {
        ProductTile(
            product: product, name: name, size: Metrics.Settings.connectDisc, isRound: true, fill: Palette.tint)
    }
}

/// Two short ends while apart, dashes on their way while it tries, one calm line once joined.
private struct ConnectLine: View {
    let link: ConnectLink
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Set once on appear: the dashes move in the render server, never a body per frame.
    @State private var isMoving = false

    private static let dash = Metrics.Spacing.s

    var body: some View {
        ZStack {
            switch link {
            case .apart:
                HStack(spacing: Metrics.Spacing.l) {
                    end; end
                }
            case .trying:
                AcrossLine()
                    .stroke(style: StrokeStyle(lineWidth: height, dash: [Self.dash], dashPhase: phase))
                    .foregroundStyle(Palette.fg)
                    .animation(
                        reduceMotion ? nil : .linear(duration: 0.6).repeatForever(autoreverses: false), value: isMoving
                    )
                    .onAppear { isMoving = true }
                    .onDisappear {
                        var still = Transaction()
                        still.disablesAnimations = true
                        withTransaction(still) { isMoving = false }
                    }
            case .joined:
                Capsule().fill(Palette.ok)
            }
        }
        .frame(height: height)
        .motion(Motion.standard, value: link)
    }

    private var height: CGFloat { Metrics.Settings.connectLineHeight }
    private var phase: CGFloat { isMoving && !reduceMotion ? -Self.dash * 2 : 0 }
    private var end: some View { Capsule().fill(Palette.faint) }
}

nonisolated private struct AcrossLine: Shape {
    func path(in rect: CGRect) -> Path {
        Path { path in
            path.move(to: CGPoint(x: rect.minX, y: rect.midY))
            path.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        }
    }
}

#if DEBUG
    #Preview("Apart, trying, joined") {
        VStack(spacing: Metrics.Spacing.xl) {
            ConnectPicture(things: [(.claude, "Claude"), (.chatgpt, "ChatGPT")], link: .apart)
            ConnectPicture(things: [(.claude, "Claude"), (.chatgpt, "ChatGPT")], link: .trying)
            ConnectPicture(things: [(.onePassword, "1Password")], link: .joined)
        }
        .padding(Metrics.gutter)
        .background(Palette.bg)
    }
#endif
