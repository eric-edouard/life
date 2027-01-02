import Foundation
import LifeWire
import UserNotifications

// MARK: - Chat messages

extension ChatMessageNotification {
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
}

// MARK: - Draft ready

extension DraftReadyNotification {
    public static var editAction: UNNotificationAction {
        UNNotificationAction(
            identifier: edit, title: "Edit…", options: [.foreground],
            icon: UNNotificationActionIcon(systemImageName: "pencil"))
    }

    /// A draft-ready notification's actions: Send, Edit… and Later; no Send on a card that asks who its recipient is or
    /// whose draft is being redone (`isSendable`), which its Send would refuse.
    public static func actions(_ kept: Kept) -> [UNNotificationAction] {
        (kept.isSendable ? [OwnerRequestNotification.sendAction] : []) + [
            editAction, OwnerRequestNotification.laterAction,
        ]
    }
}

// MARK: - Owner requests

extension OwnerRequestNotification {
    /// Whether two notifications are one card with the same words: a changed card is another to answer.
    public static func isSame(_ one: UNNotificationRequest, as other: UNNotificationRequest) -> Bool {
        isSame(
            identifier: one.identifier, userInfo: one.content.userInfo,
            as: other.identifier, otherUserInfo: other.content.userInfo)
    }

    /// The send category's Send (the Watch shows it), for the phone or Watch unlocked; the expanded view builds its own
    /// from `buttons`.
    public static var sendAction: UNNotificationAction {
        UNNotificationAction(
            identifier: send, title: "Send", options: [.authenticationRequired],
            icon: UNNotificationActionIcon(systemImageName: "paperplane"))
    }

    /// Fix it: opens the app on the fix.
    public static var fixAction: UNNotificationAction {
        UNNotificationAction(identifier: fix, title: "Fix it", options: [.foreground])
    }

    /// Later: the one word a button carries.
    public static var laterAction: UNNotificationAction {
        UNNotificationAction(
            identifier: later, title: "Later", options: [],
            icon: UNNotificationActionIcon(systemImageName: "clock"))
    }

    /// Reply…: his own words, typed or dictated. A category's button, so the Watch shows it.
    public static var replyAction: UNTextInputNotificationAction {
        UNTextInputNotificationAction(
            identifier: reply, title: "Reply…", options: [.authenticationRequired],
            icon: UNNotificationActionIcon(systemImageName: "text.bubble"),
            textInputButtonTitle: "Tell", textInputPlaceholder: "Your words")
    }

    /// Up to 4 smart actions for the expanded notification: the recommended/main option first, then other eligible
    /// one-tap options (in card order), then Reply… (when the card takes his own words, drafts included), then Later
    /// (`takesLater`) while there is room. What got no button is named (`onlyInLife`).
    public static func actions(_ requestForOwner: RequestForOwner) -> [UNNotificationAction] {
        actionSpecs(requestForOwner).map { spec in
            switch spec.kind {
            case .fix: return fixAction
            case .reply: return replyAction
            case .later: return laterAction
            case .option(let isDestructive, let symbol):
                var opts: UNNotificationActionOptions = [.authenticationRequired]
                if isDestructive { opts.insert(.destructive) }
                let icon = symbol.map { UNNotificationActionIcon(systemImageName: $0) }
                return UNNotificationAction(identifier: spec.id, title: spec.title, options: opts, icon: icon)
            }
        }
    }

    /// The expanded notification's actions, from what its `userInfo` kept: a draft-ready one's (no Send when what it
    /// kept doesn't read), else the kept card's; nil when it kept neither (its card couldn't be read in time), so its
    /// category's own Reply… and Later stay.
    public static func expandedActions(userInfo: [AnyHashable: Any]) -> [UNNotificationAction]? {
        if DraftReadyNotification.isDraftReady(userInfo) {
            return DraftReadyNotification.actions(
                DraftReadyNotification.kept(in: userInfo) ?? .init(digest: "", isSendable: false))
        }
        return card(in: userInfo).map(actions)
    }
}

// MARK: - Thread & tapped answers

extension ThreadNotification {
    /// Reply: opens Life on his words.
    public static func replyAction(titled title: String) -> UNTextInputNotificationAction {
        UNTextInputNotificationAction(
            identifier: reply, title: title, options: [.authenticationRequired, .foreground],
            textInputButtonTitle: "Send", textInputPlaceholder: "Reply to Life")
    }

    /// An ended answer's two buttons: its category's, and set again by the expanded view. iOS opens the keyboard over the
    /// expanded answer when the text reply is only the category's.
    public static func endedActions(openTitle: String) -> [UNNotificationAction] {
        [
            replyAction(titled: "Reply…"),
            UNNotificationAction(identifier: open, title: openTitle, options: [.foreground]),
        ]
    }

    /// The expanded answer's buttons when it asks one question (Life's own pick first, then Reply… when there is room);
    /// nil otherwise, and the category's stay.
    public static func expandedActions(userInfo: [AnyHashable: Any]) -> [UNNotificationAction]? {
        guard userInfo[askTitleKey] != nil, let answer = userInfo[answerKey] as? String,
            let question = askable(in: answer)
        else { return nil }
        let buttons = question.answers.map {
            UNNotificationAction(
                identifier: answerPrefix + $0.answer, title: $0.answer, options: [.authenticationRequired])
        }
        return buttons + (buttons.count < 4 ? [replyAction(titled: "Reply…")] : [])
    }
}

extension ThreadNotification.TappedAnswer {
    /// Nil unless `action` is one of the answers to the question `request` kept.
    public init?(_ action: String, on request: UNNotificationRequest) {
        self.init(
            action, notification: request.identifier, thread: request.content.threadIdentifier,
            userInfo: request.content.userInfo)
    }

    /// Puts where his answer stands in its notification's place: silent, without buttons. One he stopped goes.
    @preconcurrency @MainActor public func replace(
        on center: some DeliveredNotifications, as standing: ThreadNotification.Standing, marking: [String: Any]
    ) async {
        guard let said = said(standing) else {
            center.removeDeliveredNotifications(withIdentifiers: [notification])
            return
        }
        let content = UNMutableNotificationContent()
        (content.title, content.body) = said
        content.userInfo = userInfo.merging(marking) { $1 }
        content.threadIdentifier = thread
        content.interruptionLevel = .passive
        await withCheckedContinuation { added in
            center.add(UNNotificationRequest(identifier: notification, content: content, trigger: nil)) { _ in
                added.resume()
            }
        }
    }
}

/// iOS's notification center, as far as replacing a tapped answer's notification needs it.
public protocol DeliveredNotifications {
    func add(_ request: UNNotificationRequest, withCompletionHandler done: (@Sendable ((any Error)?) -> Void)?)
    func removeDeliveredNotifications(withIdentifiers identifiers: [String])
}

extension UNUserNotificationCenter: DeliveredNotifications {}

// MARK: - Calendar

extension CalendarNotification {
    public static var actions: [UNNotificationAction] {
        [
            UNNotificationAction(
                identifier: remove, title: "Remove", options: [.destructive],
                icon: UNNotificationActionIcon(systemImageName: "calendar.badge.minus")),
            UNNotificationAction(
                identifier: openInCalendar, title: "Open in Calendar", options: [.foreground],
                icon: UNNotificationActionIcon(systemImageName: "calendar")),
        ]
    }
}
