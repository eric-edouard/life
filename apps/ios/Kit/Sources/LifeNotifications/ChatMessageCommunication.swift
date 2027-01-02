import Foundation
import Intents
import LifeWire
import UserNotifications

extension ChatMessageNotification {
    /// `content` as a message from this chat, so iOS draws the chat's `picture` in front, Life's mark small on it. The
    /// chat is the one sender, a group too: named as the group of a message, iOS would put who wrote in the title.
    /// iOS is told nothing it can keep: the handle is the push's opaque id, never a number, and the message is never
    /// donated (`INInteraction`), so no chat reaches Siri. Throws when iOS refuses.
    public static func communication(
        _ content: UNNotificationContent, from payload: ChatMessageNotificationPayload, picture: Data?
    ) throws -> UNNotificationContent {
        try content.updating(from: intent(content.body, from: payload, picture: picture))
    }

    static func intent(
        _ words: String, from payload: ChatMessageNotificationPayload, picture: Data?
    ) -> INSendMessageIntent {
        let chat = INPerson(
            personHandle: INPersonHandle(value: payload.pushId, type: .unknown), nameComponents: nil,
            displayName: title(of: payload), image: picture.map { INImage(imageData: $0) }, contactIdentifier: nil,
            customIdentifier: payload.pushId)
        return INSendMessageIntent(
            recipients: nil, outgoingMessageType: .outgoingMessageText, content: words, speakableGroupName: nil,
            conversationIdentifier: payload.pushId, serviceName: nil, sender: chat, attachments: nil)
    }
}
