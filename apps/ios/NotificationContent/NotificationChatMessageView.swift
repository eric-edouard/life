import LifeUI
import LifeWire
import SwiftUI

/// Expanded rich notification view for an incoming chat message (`life.chat.message`, `life.chat.message.readonly`),
/// matching `plan/2026-12-28-message-notifications-ui-spec.md` §3.
struct NotificationChatMessageView: View {
    let payload: ChatMessageNotificationPayload
    let openLife: () -> Void
    let measured: () -> Void

    var body: some View {
        let look = ChatLook.of(payload.source)
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            header
            if payload.unreadNewCount > payload.messages.count {
                let extra = payload.unreadNewCount - payload.messages.count
                Button(action: openLife) {
                    HStack(spacing: Metrics.Spacing.xs) {
                        Text("\(extra) more in Life")
                            .font(.line)
                            .foregroundStyle(Palette.ai)
                        Glyph(.open)
                            .foregroundStyle(Palette.ai)
                    }
                }
                .buttonStyle(.plain)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                let dividerIndex: Int? =
                    payload.unreadNewCount > 0 && payload.unreadNewCount < payload.messages.count
                    ? payload.messages.count - payload.unreadNewCount : nil
                ForEach(Array(payload.messages.enumerated()), id: \.element.id) { index, msg in
                    if dividerIndex == index {
                        Text("New messages")
                            .font(.caption)
                            .foregroundStyle(Palette.muted)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, Metrics.Spacing.xs)
                    }
                    bubbleRow(msg, look: look)
                }
                if let reaction = payload.reaction {
                    reactionFoot(reaction)
                }
            }
            footer
        }
        .padding(Metrics.Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.bg)
        .onAppear(perform: measured)
        .onChange(of: payload.messages.count) { _, _ in measured() }
    }

    private var header: some View {
        Button(action: openLife) {
            HStack(spacing: Metrics.Spacing.m) {
                Face(
                    name: payload.name,
                    kind: payload.partyKind,
                    pictureID: payload.chatPicture?.oneID,
                    size: Metrics.disc,
                    isGroup: payload.isGroup
                )
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(payload.name)
                        .font(.rowTitle)
                        .foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: Metrics.Spacing.xs) {
                        NetworkMark(network: payload.source)
                        Text(payload.networkLabel)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                        if payload.unreadNewCount > 1 {
                            Text("· \(payload.unreadNewCount) new")
                                .font(.line)
                                .foregroundStyle(Palette.muted)
                        }
                    }
                }
                Spacer(minLength: Metrics.Spacing.zero)
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private func bubbleRow(_ m: ChatMessageNotificationPayload.Message, look: ChatLook) -> some View {
        VStack(alignment: m.fromMe ? .trailing : .leading, spacing: Metrics.Spacing.xs) {
            if payload.isGroup, !m.fromMe {
                Text(m.senderName)
                    .font(.caption)
                    .foregroundStyle(Palette.muted)
                    .padding(.leading, Metrics.Spacing.xs)
            }
            MessageBubble(tone: m.fromMe ? .sent : .theirs, look: look) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    if let reply = m.replyToSnippet, !reply.isEmpty {
                        Text(reply)
                            .font(.caption)
                            .opacity(0.75)
                            .lineLimit(2)
                            .padding(.leading, Metrics.Spacing.s)
                            .overlay(alignment: .leading) {
                                Rectangle().frame(width: 2).opacity(0.45)
                            }
                    }
                    Text(messageBody(m))
                        .font(.line)
                        .fixedSize(horizontal: false, vertical: true)
                    if let translation = m.translatedText?.trimmingCharacters(in: .whitespacesAndNewlines),
                        !translation.isEmpty, translation != m.text.trimmingCharacters(in: .whitespacesAndNewlines)
                    {
                        Text(translation)
                            .font(.caption)
                            .opacity(0.85)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: m.fromMe ? .trailing : .leading)
        }
    }

    private func reactionFoot(_ r: ChatMessageNotificationPayload.Reaction) -> some View {
        let quote = r.onText.map { " to “\($0)”" } ?? ""
        let text = payload.isGroup ? "\(r.senderName) reacted \(r.emoji)\(quote)" : "Reacted \(r.emoji)\(quote)"
        return Text(text)
            .font(.line)
            .foregroundStyle(Palette.muted)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var footer: some View {
        if payload.isAlreadyRead {
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(.tick).foregroundStyle(Palette.ok)
                Text("You’ve read this").font(.line).foregroundStyle(Palette.muted)
            }
        } else if !payload.canSend, let reason = payload.cantSendReason, !reason.isEmpty {
            Text(reason)
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        } else if payload.messages.contains(where: { $0.text.count >= 1000 }) {
            Button(action: openLife) {
                Text("Read the rest in Life")
                    .font(.line)
                    .foregroundStyle(Palette.ai)
            }
            .buttonStyle(.plain)
        }
    }

    private func messageBody(_ m: ChatMessageNotificationPayload.Message) -> String {
        if let unavailable = m.unavailable { return unavailable.line }
        let trimmed = m.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let call = m.call, call.missed {
            return call.video ? "Missed video call" : "Missed call"
        }
        if m.kind == .voice {
            if !trimmed.isEmpty { return "Voice message: \(trimmed)" }
            if let ms = m.voiceDurationMs, ms > 0 {
                let secs = max(1, ms / 1000)
                return String(format: "Voice message, %d:%02d", secs / 60, secs % 60)
            }
            return "Voice message"
        }
        if let label = m.mediaLabel, !label.isEmpty {
            return trimmed.isEmpty ? label : "\(label): \(trimmed)"
        }
        return trimmed.isEmpty ? "New message" : trimmed
    }
}
