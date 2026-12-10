import LifeUI
import SwiftUI

/// The pieces every v1 screen is drawn with (the app design's `ak-p`, `ak-b`, `chip`, `tile`): a fill of the palette,
/// never a border, and nothing tappable under 44 points.
/// The pill buttons: the filled one (cream in dark), the quiet one, and the done one (`ok`, an action that worked), in
/// three sizes, and busy while an action runs. A label that does not fit wraps and the pill grows with it, to 3 lines (a compact pill keeps one).
struct PillStyle: ButtonStyle {
    enum Kind { case filled, quiet, done }
    /// `large` is a screen's or a sheet's answer; `compact` sits inside a card or a row; `row` is one of several
    /// answers stacked, each on its line; `tile` shares a card's second row of answers, its icon above a 13 pt label.
    enum Size: CGFloat { case large = 54, row = 48, compact = 44, tile = 60 }

    let kind: Kind
    var size: Size = .large
    /// The action is running: its own fill, a spinner then the label, and no taps.
    var isBusy = false
    var isCompactWidth = false
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.isFadedAsBlock) private var isFadedAsBlock

    @Environment(\.dynamicTypeSize) private var typeSize

    func makeBody(configuration: Configuration) -> some View {
        let isFilled = kind != .quiet
        HStack(spacing: Metrics.Spacing.s) {
            if isBusy { Spinner() }
            configuration.label.multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                // A long label stops at 3 lines, so the answer bar stays bounded (compact pills hold one).
                .lineLimit(typeSize.isAccessibilitySize ? nil : size == .compact || size == .tile ? 1 : 3)
        }
        .font(size == .tile ? .heading : .bodyStrong)
        .foregroundStyle(isFilled ? Palette.on : Palette.fg)
        // A compact pill sits beside others in a row: it keeps less to its sides.
        .padding(
            .horizontal, size == .tile ? Metrics.Spacing.s : size == .compact ? Metrics.Spacing.m : Metrics.Spacing.l
        )
        .padding(.vertical, Metrics.Spacing.s)
        .frame(maxWidth: isCompactWidth ? nil : .infinity, minHeight: size.rawValue)
        .background(isFilled ? (kind == .done ? Palette.ok : Palette.fg) : Palette.tint, in: shape)
        .scaleEffect(configuration.isPressed && !isBusy ? 0.97 : 1)
        .motion(Motion.pillPress, value: configuration.isPressed)
        .motion(Motion.standard, value: kind)
        .motion(Motion.standard, value: isBusy)
        .opacity(isBusy ? 1 : isEnabled ? (configuration.isPressed ? 0.85 : 1) : isFadedAsBlock ? 1 : 0.4)
        .contentShape(shape)
        .allowsHitTesting(!isBusy)
    }

    /// A tile is a rounded square's corners, every other size a capsule.
    private var shape: AnyShape {
        size == .tile
            ? AnyShape(RoundedRectangle(cornerRadius: Metrics.Radius.block, style: .continuous)) : AnyShape(.capsule)
    }
}

extension ButtonStyle where Self == PillStyle {
    static func pill(
        _ kind: PillStyle.Kind, size: PillStyle.Size = .large, isBusy: Bool = false, isCompactWidth: Bool = false
    ) -> PillStyle {
        PillStyle(kind: kind, size: size, isBusy: isBusy, isCompactWidth: isCompactWidth)
    }
}
