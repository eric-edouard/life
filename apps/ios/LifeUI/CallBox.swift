import LifeWire
import SwiftUI

/// A phone call only he can make: who, the number, where it was found, and one round glass button that dials it. His tap
/// changes nothing on the card (his "I called" does).
public struct CallBox: View {
    public let call: Call
    public var canCall = true
    @Environment(\.openURL) private var openURL
    @Environment(\.dynamicTypeSize) private var typeSize
    public init(call: Call, canCall: Bool = true) { (self.call, self.canCall) = (call, canCall) }

    public var body: some View {
        // At the accessibility sizes the button goes under the words, which then keep the whole width.
        let layout =
            typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.l))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.l))
        layout {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(call.name).font(.header).foregroundStyle(Palette.fg)
                Text(call.number).font(.titleLight).monospacedDigit().foregroundStyle(Palette.fg).textSelection(
                    .enabled)
                Text([call.role, call.source].compactMap(\.self).joined(separator: " · "))
                    .font(.line).foregroundStyle(Palette.muted)
            }
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            if canCall { callButton }
        }
        .padding(Metrics.Spacing.l)
        // Plain paper, not `cardGlass`: the button is this card's one glass, and glass on glass reads flat.
        .background(Palette.paper, in: .rect(cornerRadius: Metrics.Radius.block))
    }

    private var callButton: some View {
        Button {
            openURL(call.url)
        } label: {
            LifeIcon("phone", size: Metrics.callDisc * 0.45)
                .foregroundStyle(Palette.fg)
                .frame(width: Metrics.callDisc, height: Metrics.callDisc)
                .glassEffect(.regular.tint(Palette.fg.opacity(Metrics.Opacity.wash)).interactive(), in: .circle)
                .contentShape(.circle)
        }
        .buttonStyle(.plain).accessibilityLabel("Call \(call.name)")
    }
}
