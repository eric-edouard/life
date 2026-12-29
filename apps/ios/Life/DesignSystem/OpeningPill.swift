import LifeUI
import SwiftUI

extension View {
    /// The one glass a header pill is drawn on, Life's (`MainSessionPill`) and a side chat's (`PluginChatPage`): closed it
    /// hugs its row between the round buttons, open it grows in place from its top centre. `roomWidth` is the page's,
    /// `barButton` the height of the round buttons.
    func openingPillGlass(isExpanded: Bool, roomWidth: CGFloat, barButton: CGFloat = Metrics.tapTarget) -> some View {
        let shape = RoundedRectangle(cornerRadius: isExpanded ? 28 : barButton / 2, style: .continuous)
        let available = roomWidth > 0 ? roomWidth - Metrics.Spacing.l * 2 : 320
        let expandedWidth = min(max(available, 220), 340)
        return frame(width: isExpanded ? expandedWidth : nil)
            .glassEffect(.bar.interactive(), in: shape)
            .frame(maxWidth: isExpanded ? expandedWidth : max(140, roomWidth - 136))
            .motion(Motion.toast, value: isExpanded)
    }
}

/// Behind an open header pill: a tap anywhere else on the page closes it, and so does Escape on a keyboard.
struct OpeningPillDismissal: View {
    @Binding var isExpanded: Bool
    let label: String

    var body: some View {
        if isExpanded {
            Color.clear
                .contentShape(.rect)
                .ignoresSafeArea()
                .onTapGesture(perform: close)
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel(label)
            Button("Close", action: close)
                .keyboardShortcut(.cancelAction)
                .opacity(0).allowsHitTesting(false).accessibilityHidden(true)
        }
    }

    private func close() { Motion.animate(Motion.toast) { isExpanded = false } }
}
