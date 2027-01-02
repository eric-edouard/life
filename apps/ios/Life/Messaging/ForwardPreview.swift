import LifeMessaging
import LifeUI
import SwiftUI

/// What Forward… shows before it sends (§10.5): into which chat (its mark and name), that chat's newest message as
/// its last line ("Ben: see you then", re-read as the preview opens), then exactly what goes, its words and files, as
/// the bubble it will be, and one Send. A refusal (the chat moved since) shows in its own words over Send; Send is off
/// while the last line loads, while out of reach, and while sending. Values in, taps out: the sheet asks the card.
struct ForwardPreview: View {

    let chatName: String
    let network: String?
    /// The chat's newest message as one line; nil while it is read again.
    let lastLine: String?
    /// Why it couldn't be read, and his Try again.
    var unread: String?
    var readAgain: () -> Void = { /* it was read */  }
    /// The words going, exactly; nil for files alone.
    let words: String?
    /// The files going, by name.
    var files: [String] = []
    var look: ChatLook = .of(nil)
    /// Why Life refused it, word for word ("That message changed since you previewed it").
    var refusal: String?
    var isSending = false
    /// Off while Life or the chat's network is out of reach.
    var canSend = true
    /// What holds Send that he can lift, and the way to it where the sheet can keep this chat picked meanwhile.
    var blocked: String?
    var recovery: SendRecovery?
    let send: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            HStack(spacing: Metrics.Spacing.s) {
                NetworkMark(network: network, size: Metrics.Chat.headFace)
                Text(PhoneCopy.forwardTo(chatName)).font(.header).accessibleLineLimit()
            }
            .accessibilityElement(children: .combine)
            Group {
                if let lastLine {
                    Text(lastLine).font(.line).foregroundStyle(Palette.muted).lineLimit(2)
                        .accessibilityLabel("Last in this chat: \(lastLine)")
                } else if let unread {
                    HStack(spacing: Metrics.Spacing.s) {
                        Text(unread).font(.line).foregroundStyle(Palette.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Button(PhoneCopy.tryAgain, action: readAgain).buttonStyle(.pill(.quiet, size: .compact))
                            .fixedSize()
                    }
                } else {
                    ShimmerText(text: Text(PhoneCopy.readingNewest(chatName))).font(.line)
                }
            }
            .faces(lastLine ?? unread)
            .frame(minHeight: Metrics.tapTarget)
            VStack(alignment: .trailing, spacing: Metrics.Spacing.xs) {
                ForEach(files, id: \.self) { name in
                    MessageBubble(tone: .sent, look: look) {
                        Label {
                            Text(name).accessibleLineLimit()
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
            .accessibilityLabel("Goes as: \(([words].compactMap(\.self) + files).joined(separator: ", "))")
            VStack(spacing: Metrics.Spacing.s) {
                if let refusal {
                    Text(refusal).font(.meta).foregroundStyle(Palette.flag)
                        .frame(maxWidth: .infinity, alignment: .leading).appears()
                }
                if let blocked {
                    HStack(spacing: Metrics.Spacing.s) {
                        Text(blocked).font(.meta).foregroundStyle(Palette.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if let recovery {
                            SendRecoveryButton(recovery: recovery, isOverSheet: true).appears(Motion.fade)
                        }
                    }
                    .frame(minHeight: Metrics.tapTarget).appears()
                }
                Button(GlanceCopy.send, action: send)
                    .buttonStyle(PillStyle(kind: .filled, isBusy: isSending))
                    .disabled(!canSend || isSending || lastLine == nil)
            }
        }
        .motion(Motion.standard, value: refusal)
        .motion(Motion.standard, value: blocked)
    }
}
