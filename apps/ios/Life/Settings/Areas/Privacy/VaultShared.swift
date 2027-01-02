import LifeThreadState
import LifeUI
import MacLink
import SwiftUI

/// 32 pt icon tile for Vault rows (`Metrics.Settings.rowTile`), on `Palette.tint` with `Palette.fg` glyph.
struct VaultIconTile: View {
    let mark: Glyph.Mark

    var body: some View {
        Glyph(mark, size: 18)
            .foregroundStyle(Palette.fg)
            .frame(width: Metrics.Settings.rowTile, height: Metrics.Settings.rowTile)
            .background(Palette.tint, in: .rect(cornerRadius: 9, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// 32 pt letter tile for a website: first letter on `Palette.tint`. No favicon is ever fetched.
struct VaultLetterTile: View {
    let site: String

    private var initial: String {
        site.first.map { String($0).uppercased() } ?? "?"
    }

    var body: some View {
        Text(verbatim: initial)
            .font(.rowTitle)
            .foregroundStyle(Palette.fg)
            .frame(width: Metrics.Settings.rowTile, height: Metrics.Settings.rowTile)
            .background(Palette.tint, in: .rect(cornerRadius: 9, style: .continuous))
            .accessibilityHidden(true)
    }
}

/// One Vault index row with a fixed-height detail slot so values fade in without shifting rows below.
struct VaultRowButton<Leading: View>: View {
    let title: String
    let detail: String?
    var isFlagged = false
    var isMuted = false
    var id: String?
    var standMark: String?
    @ViewBuilder let leading: Leading
    let zooming: (_ zoomFrom: String) -> Void
    @State private var zoomScope = UUID()

    var body: some View {
        let source = zoomID(zoomScope, id ?? title)
        Button {
            zooming(source)
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                leading
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
                    ZStack(alignment: .leading) {
                        // Keeps one line's height while unread so nothing shifts when the value lands.
                        Text(verbatim: " ").font(.line).hidden().accessibilityHidden(true)
                        if let detail {
                            Text(detail)
                                .font(.line)
                                .foregroundStyle(isFlagged ? Palette.flag : Palette.muted)
                                .opacity(isMuted && !isFlagged ? Metrics.Opacity.dim : 1)
                                .appears(Motion.fadeInOnly)
                        }
                    }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                RowValue()
            }
            .padding(.vertical, Metrics.Spacing.s)
            .frame(minHeight: Metrics.Settings.row)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
        .identified(id)
        .pageZoomSource(source)
        .modifier(OptionalStands(mark: standMark))
    }
}

private struct OptionalStands: ViewModifier {
    let mark: String?

    @ViewBuilder func body(content: Content) -> some View {
        if let mark {
            content.stands(as: mark)
        } else {
            content
        }
    }
}

/// Decorative device-to-computer Vault drawing (120 pt tall, hidden at accessibility sizes and from VoiceOver).
/// On Sync, `lineProgress` animates 0 -> 0.5 while comparing -> 1.0 in `Palette.ok` when all items are the same.
struct VaultDevicePicture: View {
    enum Mode { case hub, sync }
    let mode: Mode
    var lineProgress: CGFloat = 0
    var isAllSame = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        if !dynamicTypeSize.isAccessibilitySize {
            Canvas { context, size in
                let scale = min(size.width / 300, size.height / 112)
                let offsetX = (size.width - 300 * scale) / 2
                let offsetY = (size.height - 112 * scale) / 2
                context.translateBy(x: offsetX, y: offsetY)
                context.scaleBy(x: scale, y: scale)

                drawLeftDevice(in: context)
                drawLine(in: context)
                drawComputer(in: context)
            }
            .overlay {
                GeometryReader { proxy in
                    let scale = min(proxy.size.width / 300, proxy.size.height / 112)
                    let offsetX = (proxy.size.width - 300 * scale) / 2
                    let offsetY = (proxy.size.height - 112 * scale) / 2
                    ZStack(alignment: .topLeading) {
                        if PhoneServices.keepsPaymentCards {
                            plateGlyph(.key, x: 37, y: 28, scale: scale, ox: offsetX, oy: offsetY)
                            plateGlyph(.card, x: 37, y: 56, scale: scale, ox: offsetX, oy: offsetY)
                            plateGlyph(.key, x: 37, y: 84, scale: scale, ox: offsetX, oy: offsetY)
                        } else {
                            plateGlyph(.key, x: 21, y: 36, scale: scale, ox: offsetX, oy: offsetY)
                            plateGlyph(.key, x: 21, y: 64, scale: scale, ox: offsetX, oy: offsetY)
                        }
                        let rightTop: Glyph.Mark = (mode == .sync || lineProgress > 0) ? .lock : .globe
                        let rightBottom: Glyph.Mark = (mode == .sync || lineProgress > 0) ? .lock : .key
                        plateGlyph(rightTop, x: 203, y: 36, scale: scale, ox: offsetX, oy: offsetY)
                        plateGlyph(rightBottom, x: 203, y: 64, scale: scale, ox: offsetX, oy: offsetY)
                    }
                }
            }
            .aspectRatio(2.5, contentMode: .fit)
            .frame(maxWidth: .infinity)
            .padding(.bottom, Metrics.Spacing.m)
            .animation(reduceMotion ? nil : Motion.morph, value: lineProgress)
            .animation(reduceMotion ? nil : Motion.standard, value: isAllSame)
            .accessibilityHidden(true)
        }
    }

    private func plateGlyph(
        _ mark: Glyph.Mark, x: CGFloat, y: CGFloat, scale: CGFloat, ox: CGFloat, oy: CGFloat
    ) -> some View {
        Glyph(mark, size: 15 * scale)
            .foregroundStyle(Palette.fg)
            .position(x: ox + (x + 8) * scale, y: oy + (y + 8) * scale)
    }

    private func drawLeftDevice(in context: GraphicsContext) {
        if PhoneServices.keepsPaymentCards {
            fillRounded(context, CGRect(x: 20, y: 0, width: 72, height: 112), 16, Palette.frame)
            fillRounded(context, CGRect(x: 24, y: 4, width: 64, height: 104), 12, Palette.paper)
            drawPlate(in: context, x: 32, y: 24, width: 48)
            drawPlate(in: context, x: 32, y: 52, width: 48)
            drawPlate(in: context, x: 32, y: 80, width: 48)
        } else {
            fillRounded(context, CGRect(x: 0, y: 20, width: 110, height: 72), 10, Palette.frame)
            fillRounded(context, CGRect(x: 4, y: 24, width: 102, height: 64), 6, Palette.paper)
            drawPlate(in: context, x: 16, y: 32, width: 78)
            drawPlate(in: context, x: 16, y: 60, width: 62)
            fillRounded(context, CGRect(x: -8, y: 94, width: 126, height: 7), 3.5, Palette.frame)
        }
    }

    private func drawComputer(in context: GraphicsContext) {
        fillRounded(context, CGRect(x: 182, y: 20, width: 110, height: 72), 10, Palette.frame)
        fillRounded(context, CGRect(x: 186, y: 24, width: 102, height: 64), 6, Palette.paper)
        drawPlate(in: context, x: 198, y: 32, width: 78)
        drawPlate(in: context, x: 198, y: 60, width: 62)
        fillRounded(context, CGRect(x: 174, y: 94, width: 126, height: 7), 3.5, Palette.frame)
    }

    private func drawLine(in context: GraphicsContext) {
        var base = Path()
        base.move(to: CGPoint(x: 126, y: 58))
        base.addLine(to: CGPoint(x: 158, y: 58))
        context.stroke(base, with: .color(Palette.frame), style: StrokeStyle(lineWidth: 5, lineCap: .round))
        if lineProgress > 0 {
            let clamped = min(max(lineProgress, 0), 1)
            let active = base.trimmedPath(from: 0, to: clamped)
            context.stroke(
                active,
                with: .color(isAllSame ? Palette.ok : Palette.fg),
                style: StrokeStyle(lineWidth: 5, lineCap: .round)
            )
        }
    }

    private func drawPlate(in context: GraphicsContext, x: CGFloat, y: CGFloat, width: CGFloat) {
        fillRounded(context, CGRect(x: x, y: y, width: width, height: 24), 7, Palette.tint)
        let barWidth = max(10, width - 34)
        fillRounded(context, CGRect(x: x + 26, y: y + 10, width: barWidth, height: 4), 2, Palette.frame)
    }

    private func fillRounded(_ context: GraphicsContext, _ rect: CGRect, _ radius: CGFloat, _ color: Color) {
        context.fill(Path(roundedRect: rect, cornerRadius: radius, style: .continuous), with: .color(color))
    }
}

/// Fixed two-line status slot under a step's main button: empty when all is well so errors never shift buttons.
struct VaultStatusLine: View {
    let text: String?
    var isFlagged = true

    var body: some View {
        ZStack(alignment: .topLeading) {
            Text(verbatim: " \n ").font(.line).hidden().accessibilityHidden(true)
            if let text, !text.isEmpty {
                Text(text)
                    .font(.line)
                    .foregroundStyle(isFlagged ? Palette.flag : Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                    .appears(Motion.fadeInOnly)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.top, Metrics.Spacing.xs)
        .onChange(of: text) { _, next in
            if let next, !next.isEmpty, isFlagged {
                AccessibilityNotification.Announcement(next).post()
            }
        }
    }
}

/// Quiet line under a computer group when the computer isn't answering and a last-known timestamp exists.
struct VaultLastKnownLine: View {
    let date: Date

    var body: some View {
        Text("Your computer isn’t answering. This is from \(VaultCopy.shortTime(date)).")
            .font(.line)
            .foregroundStyle(Palette.muted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, Metrics.Spacing.xs)
    }
}

/// Holds a row's measured height when `isLocked` becomes true (e.g. deleted / signed out / acted on) so nothing
/// below moves until the page is next opened, locked, searched, or compared.
struct VaultHeldRow<Content: View>: View {
    let holdsHeight: Bool
    @ViewBuilder let content: Content
    @State private var heldHeight: CGFloat?

    var body: some View {
        content
            .frame(
                minHeight: holdsHeight
                    ? max(heldHeight ?? Metrics.Settings.row, Metrics.Settings.row) : Metrics.Settings.row
            )
            .onGeometryChange(for: CGFloat.self, of: \.size.height) { height in
                if !holdsHeight, height > 0 {
                    heldHeight = height
                }
            }
            .onChange(of: holdsHeight) { _, locked in
                if !locked { heldHeight = nil }
            }
    }
}

/// Shared copy helpers for Vault screens.
enum VaultCopy {
    static func checkName(for method: InlineFaceID.Method) -> String {
        switch method {
        case .faceID: "Face ID"
        case .touchID: "Touch ID"
        case .opticID: "Optic ID"
        case .passcode: "your passcode"
        }
    }

    static func shortTime(_ date: Date) -> String {
        date.formatted(date: .omitted, time: .shortened)
    }

    static func dayMonth(_ date: Date) -> String {
        date.formatted(.dateTime.day().month(.wide))
    }

    static func plural(_ count: Int, _ singular: String, _ plural: String? = nil) -> String {
        "\(count) \(count == 1 ? singular : (plural ?? "\(singular)s"))"
    }
}
