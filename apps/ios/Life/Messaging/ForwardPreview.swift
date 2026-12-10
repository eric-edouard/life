import LifeUI
import SwiftUI

/// What Forward… shows before it sends (§10.5): into which chat (its mark and name), that chat's newest message as
/// its last line ("Ben: see you then", re-read as the preview opens), then exactly what goes, its words and files, as
/// the bubble it will be, and one Send. A refusal (the chat moved since) shows in its own words over Send; Send is off
/// while the last line loads, while out of reach, and while sending. Values in, taps out: the sheet asks the card.
struct ForwardPreview: View {
    @Environment(\.dynamicTypeSize) private var typeSize: DynamicTypeSize

    let chatName: String
    let network: String?
    /// The chat's newest message as one line; nil while it is read again.
    let lastLine: String?
    /// The words going, exactly; nil for files alone.
    let words: String?
    /// The files going, by name.
    var files: [String] = []
    var look: ChatLook = .of(nil)
    /// Why Life refused it, word for word ("Ben wrote since you opened this. Check and send again").
    var refusal: String?
    var isSending = false
    /// Off while Life or the chat's network is out of reach.
    var canSend = true
    let send: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            HStack(spacing: Metrics.Spacing.s) {
                NetworkMark(network: network, size: Metrics.Chat.headFace)
                Text("Forward to \(chatName)").font(.header).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
            }
            .accessibilityElement(children: .combine)
            Group {
                if let lastLine {
                    Text(lastLine).font(.line).foregroundStyle(Palette.muted).lineLimit(2)
                        .accessibilityLabel("Last in this chat: \(lastLine)")
                } else {
                    ShimmerText(text: Text("Reading \(chatName)'s newest…")).font(.line)
                }
            }
            .faces(lastLine)
            VStack(alignment: .trailing, spacing: Metrics.Spacing.xs) {
                ForEach(files, id: \.self) { name in
                    MessageBubble(tone: .sent, look: look) {
                        Label {
                            Text(name).lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                        } icon: {
                            Glyph(.doc, size: Metrics.Chat.badge)
                        }
                    }
                    .font(.line).messageSide(isMine: true)
                }
                if let words, !words.isEmpty {
                    MessageBubble(tone: .sent, look: look) { Text(words) }.font(.line).messageSide(isMine: true)
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("Goes as: \(([words].compactMap { $0 } + files).joined(separator: ", "))")
            VStack(spacing: Metrics.Spacing.s) {
                if let refusal {
                    Text(refusal).font(.meta).foregroundStyle(Palette.flag)
                        .frame(maxWidth: .infinity, alignment: .leading).appears()
                }
                Button("Send", action: send)
                    .buttonStyle(PillStyle(kind: .filled, isBusy: isSending))
                    .disabled(!canSend || isSending || lastLine == nil)
            }
        }
        .motion(Motion.standard, value: refusal)
    }
}
