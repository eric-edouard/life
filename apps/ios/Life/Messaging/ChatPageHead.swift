import LifeReadState
import LifeWire
import LifeUI
import SwiftUI
import UIKit

struct ChatPageHead: View {
    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

    let faces: [ChatFace]
    let name: String
    /// "Telegram · Lena, Sara and 3 more".
    let subline: String
    /// The chat's networks: one, or a merged chat's.
    var networks: [String] = []
    /// A group's members past `faces` (its `more`), counted in the stack's "+N".
    var more = 0
    var isTyping = false
    /// Where the chat opens in its app; nil: no app on the phone takes it.
    var open: ChatOpen?
    var openInfo: () -> Void = {}

    var body: some View {
        Button(action: openInfo) {
            HStack(spacing: Metrics.Spacing.s) {
                if faces.count > 1 {
                    StackedFaces(faces: faces, size: Metrics.Chat.headFace, more: more)
                } else if let face = faces.first {
                    Face(name: face.name, pictureID: face.pictureID, size: Metrics.Chat.headFace)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    Text(name).font(.rowTitle).foregroundStyle(Palette.fg).lineLimit(
                        typeSize.isAccessibilitySize ? nil : 1)
                    HStack(spacing: Metrics.Spacing.xs) {
                        if networks.count > 1 {
                            ForEach(networks, id: \.self) { NetworkMark(network: $0, size: Metrics.Chat.badge / 4 * 3) }
                        }
                        Text(isTyping ? "typing…" : subline).font(.meta)
                            .foregroundStyle(isTyping ? Palette.ai : Palette.muted).lineLimit(
                                typeSize.isAccessibilitySize ? nil : 1
                            )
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
        .accessibilityLabel("\(name), \(isTyping ? "typing" : subline)")
        .accessibilityAddTraits(.isButton)
        .accessibilityHint("Shows the chat’s details")
    }
}
