import LifeUI
import LifeWire
import SwiftUI

/// How the chat list groups his chats (`phone.messagingRows`), first in the filter's row: a row per person, or one per
/// app's chat. Both marks always show, the one in use lit; a tap anywhere on it takes the other.
struct ChatRowsToggle: View {
    let rows: MessagingRows
    let pick: (MessagingRows) -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button {
            pick(rows == .person ? .chat : .person)
        } label: {
            HStack(spacing: Metrics.Spacing.zero) {
                mark("person", isOn: rows == .person)
                mark("talk", isOn: rows == .chat)
            }
            .background(alignment: rows == .person ? .leading : .trailing) {
                Circle().fill(Palette.fg).frame(width: Metrics.chip).opacity(isEnabled ? 1 : 0.4)
            }
            .pillFill(Palette.tint).pillFill(Palette.bg)
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .motion(Motion.standard, value: rows)
        .accessibilityLabel("Show chats")
        .accessibilityValue(rows == .person ? "By person" : "By app")
    }

    private func mark(_ icon: String, isOn: Bool) -> some View {
        LifeIcon(icon, size: 16)
            .foregroundStyle(isOn ? Palette.on : isEnabled ? Palette.muted : Palette.faint)
            .frame(width: Metrics.chip, height: Metrics.chip)
    }
}
