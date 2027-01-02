import Foundation
import UserNotifications
import Wire

/// Compact rich notification payload returned by `read_chat_notification` (`apps/server/src/host/messaging/chat-notification-read.ts`).
public struct ChatMessageNotificationPayload: Decodable, Sendable, Equatable {
    public struct CallInfo: Decodable, Sendable, Equatable {
        public let missed: Bool
        public let video: Bool
    }

    public struct Message: Decodable, Sendable, Equatable, Identifiable {
        public let at: Date
        public let call: CallInfo?
        public let fromMe: Bool
        public let id: String
        public let kind: ChatMessage.Kind
        public let mediaLabel: String?
        public let replyToSnippet: String?
        public let senderName: String
        public let senderPicture: String?
        public let text: String
        public let translatedText: String?
        public let unavailable: ChatMessage.Unavailable?
        public let voiceDurationMs: Int?
    }

    public struct Reaction: Decodable, Sendable, Equatable {
        public let at: Date
        public let emoji: String
        public let onText: String?
        public let senderName: String
    }

    public let canSend: Bool
    public let cantSendReason: String?
    public let chatPicture: ChatPicture?
    public let chatRef: String
    public let isAlreadyRead: Bool
    public let isGroup: Bool
    public let messages: [Message]
    public let name: String
    public let networkLabel: String
    public let partyKind: Party.Kind?
    public let person: String?
    public let pushId: String
    public let reaction: Reaction?
    /// The sound chosen for this chat, its person or its network; nil: his choice for messages.
    public let sound: String?
    public let source: String
    public let unreadNewCount: Int

    public static func parsed(_ json: String) throws -> Self {
        try JSONDecoder.wire.decode(Self.self, from: Data(json.utf8))
    }
}

/// Incoming chat message notifications (`chat.message` / `chat.messages.removed`), shared across iPhone, Watch,
/// Mac app, `NotificationService`, and `NotificationContent`.
public enum ChatMessageNotification {
    /// Push arrives with this category (zero actions until `NotificationService` fetches context).
    public static let unreadCategory = "life.chat.message.unread"
    /// Upgraded category when the chat accepts replies (`Reply`, `Mark as read`, `Mute for 1 hour`).
    public static let category = "life.chat.message"
    /// Upgraded category when the chat cannot send right now (`Mark as read`, `Mute for 1 hour`).
    public static let readonlyCategory = "life.chat.message.readonly"
    /// Upgraded category when the message is already read and accepts replies (`Reply`, `Mute for 1 hour`).
    public static let readCategory = "life.chat.message.read"
    /// Upgraded category when the message is already read and cannot send (`Mute for 1 hour`).
    public static let readReadonlyCategory = "life.chat.message.read.readonly"

    public static let replyActionID = "life.chat.reply"
    public static let markReadActionID = "life.chat.read"
    public static let muteActionID = "life.chat.mute1h"
    public static let unmuteActionID = "life.chat.unmute"

    public static let userInfoKey = "lifeChatMessage"
    public static let chatRefKey = "lifeChatRef"
    public static let newestIDKey = "lifeChatNewestId"
    public static let isPassiveKey = "lifeChatPassive"
    public static let resultPrefix = "chat-result/"

    public static func resultIdentifier(for pushId: String) -> String { "\(resultPrefix)\(pushId)" }

    /// Every interactive action requires an unlocked device (send invariant).
    public static var replyAction: UNTextInputNotificationAction {
        UNTextInputNotificationAction(
            identifier: replyActionID, title: "Reply", options: [.authenticationRequired],
            textInputButtonTitle: "Send", textInputPlaceholder: "Reply")
    }

    public static var markReadAction: UNNotificationAction {
        UNNotificationAction(identifier: markReadActionID, title: "Mark as read", options: [.authenticationRequired])
    }

    public static var muteAction: UNNotificationAction {
        UNNotificationAction(
            identifier: muteActionID, title: "Mute for 1 hour", options: [.authenticationRequired])
    }

    public static var unmuteAction: UNNotificationAction {
        UNNotificationAction(identifier: unmuteActionID, title: "Unmute", options: [.authenticationRequired])
    }

    /// What to say of a button tapped on a notification that is not this pairing's: nothing was sent or changed. Nil where
    /// nothing he asked for is lost. `isPaired`: with some computer, this notification's or not.
    public static func refused(_ actionID: String, typed: String?, isPaired: Bool) -> (title: String, body: String)? {
        let why =
            isPaired
            ? "Life was paired again since this message came. Open its chat in Life to try again."
            : "Life couldn’t find its pairing with your computer. Open Life to check it."
        switch actionID {
        case replyActionID:
            let words = (typed ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            return words.isEmpty ? nil : ("Not sent", "\(why)\nYou wrote: “\(words)”")
        case muteActionID: return ("Couldn’t mute", why)
        case unmuteActionID: return ("Couldn’t unmute", why)
        default: return nil
        }
    }

    /// What to say of a reply whose pairing changed while it was sent: "Not sent" only when that is proven. Nil once sent.
    public static func endedElsewhere(
        _ ended: ActionState<ActionProof>, typed: String, isPaired: Bool
    ) -> (title: String, body: String)? {
        switch (ended, DraftDelivery(ended)) {
        case (_, .sent): nil
        case (.failed, .notSent): refused(replyActionID, typed: typed, isPaired: isPaired)
        default:
            (
                "May have gone",
                "Life’s pairing changed before this was confirmed. Check the chat before sending again."
                    + "\nYou wrote: “\(typed)”"
            )
        }
    }

    public static func payload(in userInfo: [AnyHashable: Any]) -> ChatMessageNotificationPayload? {
        guard let raw = userInfo[userInfoKey] as? String else { return nil }
        do {
            return try ChatMessageNotificationPayload.parsed(raw)
        } catch {
            return nil
        }
    }

    /// Face party for `NotificationFace.adding` (1:1 person/org picture or group picture if available).
    public static func face(of payload: ChatMessageNotificationPayload) -> Party? {
        guard let id = payload.chatPicture?.oneID else { return nil }
        return Party(
            ref: payload.person ?? payload.chatRef,
            name: payload.name,
            kind: payload.partyKind ?? .person,
            line: nil,
            picture: Party.Picture(id: id))
    }

    /// "Nora on WhatsApp": whose chat, and in which app.
    public static func title(of payload: ChatMessageNotificationPayload) -> String {
        let parts = [payload.name, payload.networkLabel]
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        return parts.isEmpty ? "New message" : parts.joined(separator: " on ")
    }

    /// The notification's words on iPhone, Watch and Mac: whose chat, and the newest message alone. A banner cuts what is
    /// long, so nothing older comes before it; the expanded view has the rest.
    public static func formatted(_ payload: ChatMessageNotificationPayload) -> (title: String, body: String) {
        let title = title(of: payload)
        // A reaction newer than the messages is the news.
        if let reaction = payload.reaction {
            let quote = reaction.onText.map { " to “\(clipped($0, max: 60))”" } ?? ""
            let line =
                payload.isGroup
                ? "\(reaction.senderName) reacted \(reaction.emoji)\(quote)"
                : "Reacted \(reaction.emoji)\(quote)"
            return (title, line)
        }
        // An answered call is no news: Life never notifies one.
        guard let newest = payload.messages.last(where: { !$0.fromMe && $0.call?.missed != false }) else {
            return (title, "New message")
        }
        let words = line(for: newest, isGroup: payload.isGroup)
        guard let translation = newest.translatedText?.trimmingCharacters(in: .whitespacesAndNewlines),
            !translation.isEmpty, translation != newest.text.trimmingCharacters(in: .whitespacesAndNewlines)
        else { return (title, words) }
        return (title, "\(words)\n\(translation)")
    }

    private static func line(for m: ChatMessageNotificationPayload.Message, isGroup: Bool) -> String {
        let prefix = isGroup && !m.fromMe ? "\(m.senderName): " : ""
        let trimmed = m.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let content: String
        if let unavailable = m.unavailable {
            content = unavailable.line
        } else if let call = m.call, call.missed {
            content = call.video ? "Missed video call" : "Missed call"
        } else if m.kind == .voice {
            if !trimmed.isEmpty {
                content = "Voice message: \(trimmed)"
            } else if let ms = m.voiceDurationMs, ms > 0 {
                let secs = max(1, ms / 1000)
                content = String(format: "Voice message, %d:%02d", secs / 60, secs % 60)
            } else {
                content = "Voice message"
            }
        } else if [.photo, .video, .gif].contains(m.kind) {
            let label = m.mediaLabel ?? (m.kind == .gif ? "GIF" : m.kind == .video ? "Video" : "Photo")
            content = trimmed.isEmpty ? label : "\(label): \(trimmed)"
        } else if m.kind == .link, let label = m.mediaLabel, !label.isEmpty {
            content = label
        } else if !trimmed.isEmpty {
            content = trimmed
        } else if let label = m.mediaLabel, !label.isEmpty {
            content = label
        } else {
            content = "New message"
        }
        return prefix + content
    }

    private static func clipped(_ s: String, max: Int) -> String {
        guard s.count > max, max > 1 else { return s }
        return "\(s.prefix(max - 1))…"
    }
}
