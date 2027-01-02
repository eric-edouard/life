import Foundation

/// What a push from Life says, read from its payload: where a tapped notification opens the app, or the cards whose
/// notifications go. One mapping for every kind Life sends (`apps/push-relay/push.ts`): its cards, the appointments it added, and
/// the spoken asks it heard, answered or could not do, and the phone's own Pendant alerts.
public enum NotificationRoute: Sendable, Equatable {
    /// An appointment Life added to his calendar (`kind` `calendar.added`, category `life.calendar`): its `pushId`,
    /// which `read_life_calendar_appointment` takes, and the appointment as the service extension kept it (JSON, under
    /// `CalendarNotification.appointmentKey`) with its issuing pairing (`requestForOwnerLife`, `requestForOwnerClient`); a tap opens
    /// Calendar on it only under that exact pairing, or the thread otherwise.
    case appointment(String, kept: String?, life: String? = nil, client: String? = nil)
    /// An incoming chat message notification (`kind` `chat.message`): opaque chat `pushId`, optional extension-resolved
    /// `chatRef`, and receipt-time pairing stamp `(life, client)`.
    case chatMessage(pushId: String, chatRef: String? = nil, life: String? = nil, client: String? = nil)
    /// Chat notifications dismissed after reading or muting (`kind` `chat.messages.removed`): opaque chat `pushId`s.
    case chatMessagesRemoved(Set<String>)
    /// A local exact alert rule matched an incoming message (`kind` `exactAlert.matched`): its opaque `pushId`,
    /// resolved via `fetch` to open the matching message.
    case exactAlert(pushId: String, life: String? = nil, client: String? = nil)
    /// A new Life for the paired computer (`kind` `hostUpdate.available`, no id): a tap opens Updates, which reads the
    /// computer's live offer.
    case hostUpdate
    /// The paired computer is being moved (`kind` `hostMove.started`, no id): a tap opens the pairing scanner directly.
    case hostMove
    /// A Pendant alert the phone posted itself (`IncidentNotifier`, `route` `pendant`): a tap opens the Pendant.
    case pendant
    /// Cards that closed (answered anywhere, withdrawn, lapsed): their `pushId`s, a background push never
    /// shown, so never tapped (`kind` `requestsForOwner.removed`). Their notifications are removed.
    case removed(Set<String>)
    /// A new request (`kind` `requestForOwner.new`): its `pushId`, beside `aps` (`host/owner-request-push.ts`),
    /// and the request as the service extension kept it (JSON, under `requestForOwner`: `OwnerRequestNotification.userInfoKey`)
    /// with the Life it was read from (`requestForOwnerLife`, `requestForOwnerClient`), so a tap shows it before any read only under
    /// that exact pairing. `draftFor`: who its chat draft is for, read off the title shown.
    case requestForOwner(
        String, requestForOwner: String?, life: String?, client: String? = nil, draftFor: String? = nil)
    /// Life's thread targeting a specific spoken/thread exchange (`thread.heard`, `thread.answered`, `thread.failed`).
    /// Preserves `pushId`, the extension-resolved `entryId`, and pairing stamp.
    case thread(pushId: String? = nil, entryId: Int? = nil, life: String? = nil, client: String? = nil)

    /// The `route` of the phone's own Pendant alerts.
    public static let pendantRoute: String = "pendant"

    /// The push id a card's notification carries: what `removed` names.
    public var pushId: String? { if case .requestForOwner(let id, _, _, _, _) = self { id } else { nil } }

    /// Whether Life's push naming `gone` takes the notification holding `userInfo`. A thread's goes in every state: he
    /// deleted it, or his reminder was answered elsewhere. A card's stays once it shows the result of his answer from it
    /// (`isResult`). `pushId` above stays a card's alone: every read of the open cards removes what it does not name.
    public static func isTaken(_ userInfo: [AnyHashable: Any], by gone: Set<String>, isResult: Bool) -> Bool {
        switch Self(userInfo: userInfo) {
        case .requestForOwner(let id, _, _, _, _): !isResult && gone.contains(id)
        case .thread(let id?, _, _, _): gone.contains(id)
        default: false
        }
    }

    /// Whether a `chat.messages.removed` push removes a delivered chat notification (never removes action error results).
    public static func isTakenByChatRemoval(
        _ userInfo: [AnyHashable: Any], by gone: Set<String>, isResult: Bool
    ) -> Bool {
        if case .chatMessage(let id, _, _, _) = Self(userInfo: userInfo) {
            return !isResult && gone.contains(id)
        }
        return false
    }

    /// The server sends `kind` and `pushId`, or `removed`, beside `aps`. A push that names nothing to open
    /// (`voice.waiting`, `voice.ready`) reads as nil: it opens the app as it was.
    /// `title`: the notification's, as shown.
    public init?(userInfo: [AnyHashable: Any], title: String = "") {
        let kind: String? = userInfo["kind"] as? String
        if kind == "chat.messages.removed", let removed = userInfo["removed"] as? [String] {
            self = .chatMessagesRemoved(Set(removed))
        } else if let removed = userInfo["removed"] as? [String] {
            self = .removed(Set(removed))
        } else if userInfo["route"] as? String == Self.pendantRoute {
            self = .pendant
        } else if kind == "hostUpdate.available" {
            self = .hostUpdate
        } else if kind == "hostMove.started" {
            self = .hostMove
        } else if kind == "chat.message", let id = userInfo["pushId"] as? String {
            self = .chatMessage(
                pushId: id,
                chatRef: userInfo[ChatMessageNotification.chatRefKey] as? String,
                life: userInfo[OwnerRequestNotification.lifeKey] as? String,
                client: userInfo[OwnerRequestNotification.pairingKey] as? String)
        } else if kind == "calendar.added", let id = userInfo["pushId"] as? String {
            self = .appointment(
                id,
                kept: userInfo[CalendarNotification.appointmentKey] as? String,
                life: userInfo[OwnerRequestNotification.lifeKey] as? String,
                client: userInfo[OwnerRequestNotification.pairingKey] as? String)
        } else if kind == "exactAlert.matched", let id = userInfo["pushId"] as? String {
            self = .exactAlert(
                pushId: id,
                life: userInfo[OwnerRequestNotification.lifeKey] as? String,
                client: userInfo[OwnerRequestNotification.pairingKey] as? String)
        } else if kind?.hasPrefix("thread.") == true {
            // A spoken ask heard, answered or failed: target that exact exchange.
            let entryId: Int? =
                userInfo[ThreadNotification.entryIdKey] as? Int
                ?? (userInfo[ThreadNotification.entryIdKey] as? String).flatMap(Int.init)
            self = .thread(
                pushId: userInfo["pushId"] as? String,
                entryId: entryId,
                life: userInfo[OwnerRequestNotification.lifeKey] as? String,
                client: userInfo[OwnerRequestNotification.pairingKey] as? String)
        } else if let id = userInfo["pushId"] as? String {
            self = .requestForOwner(
                id,
                requestForOwner: userInfo[OwnerRequestNotification.userInfoKey] as? String,
                life: userInfo[OwnerRequestNotification.lifeKey] as? String,
                client: userInfo[OwnerRequestNotification.pairingKey] as? String,
                draftFor: DraftReadyNotification.name(inTitle: title))
        } else {
            return nil
        }
    }
}
