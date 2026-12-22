import LifeUI
import LifeWire
import SwiftUI

/// How the chat list groups his chats (`phone.messagingRows`), at the fixed end of the filter's row: one row per person,
/// or one per app's chat, the current one ticked.
struct ChatRowsMenu: View {
    let rows: MessagingRows
    let pick: (MessagingRows) -> Void
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Menu {
            Picker(Self.title, selection: Binding(get: { rows }, set: { pick($0) })) {
                ForEach([MessagingRows.person, .chat], id: \.self) { Text(Self.name(of: $0)).tag($0) }
            }
            .pickerStyle(.inline)
            .labelsHidden()
        } label: {
            LifeIcon("people")
                .foregroundStyle(isEnabled ? Palette.fg : Palette.faint)
                .frame(width: Metrics.chip, height: Metrics.chip)
                .background(Palette.tint, in: .circle).background(Palette.bg, in: .circle)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Self.title)
        .accessibilityValue(Self.name(of: rows))
    }

    private static let title = "Show chats"

    private static func name(of rows: MessagingRows) -> String {
        switch rows {
        case .person: "By person"
        case .chat: "By app"
        }
    }
}
