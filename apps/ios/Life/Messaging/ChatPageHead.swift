import LifeWire
import LifeUI
import SwiftUI
import UIKit

/// A chat page's head in the navigation bar (§10.4): its face, or a group's faces, beside the name over a subline (the
/// network and who is in it, or "typing…" in `ai`), on the bar's leading edge and fitted to its height, a tap opening the
/// chat's info. On no glass of its own. A merged chat shows its networks' marks in the subline. A page takes it with
/// `chatPageHead(_:)`, which puts its `ChatOpenLink` on the page under the bar, where a tap reaches it.
struct ChatPageHead: View {

    let faces: [ChatFace]
    let name: String
    /// "Telegram · Lena, Sara and 3 more".
    let subline: String
    /// The chat's networks: one, or a merged chat's.
    var networks: [String] = []
    /// A group's members past `faces` (its `more`), counted in the stack's "+N".
    var more = 0
    var isTyping = false
    /// Who is typing in a group chat (e.g. ["Camille"] -> "Camille is typing…").
    internal var typingNames: [String] = []
    /// Where the chat opens in its app; nil: no app on the phone takes it.
    var open: ChatOpen?
    var openInfo: () -> Void = {}

    private var typingText: String {
        guard !typingNames.isEmpty else { return "typing…" }
        if typingNames.count == 1 { return "\(typingNames[0]) is typing…" }
        return "\(typingNames.formatted(.list(type: .and))) are typing…"
    }

    var body: some View {
        Button(action: openInfo) {
            HStack(spacing: Metrics.Spacing.s) {
                if faces.count > 1 {
                    StackedFaces(faces: faces, size: Metrics.Chat.headFace, more: more)
                } else if let face = faces.first {
                    Face(name: face.name, pictureID: face.pictureID, size: Metrics.Chat.headFace)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    Text(name).font(.rowTitle).foregroundStyle(Palette.fg).accessibleLineLimit()
                    HStack(spacing: Metrics.Spacing.xs) {
                        if networks.count > 1 {
                            ForEach(networks, id: \.self) { NetworkMark(network: $0, size: Metrics.Chat.badge / 4 * 3) }
                        }
                        Text(isTyping ? typingText : subline).font(.meta)
                            .foregroundStyle(isTyping ? Palette.ai : Palette.muted).accessibleLineLimit()
                            .contentTransition(.opacity)
                    }
                    .motion(Motion.standard, value: isTyping)
                }
                // The bar proposes the item next to no width: it takes its words' own, up to a cap.
                .frame(maxWidth: Metrics.Chat.headWords, alignment: .leading)
                .fixedSize(horizontal: true, vertical: false)
            }
        }
        .buttonStyle(.plain)
        // One element, read once: "Ben, WhatsApp" (the face would say the name again).
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(name), \(isTyping ? typingText : subline)")
        .accessibilityAddTraits(.isButton)
        .accessibilityHint("Shows the chat’s details")
    }
}
