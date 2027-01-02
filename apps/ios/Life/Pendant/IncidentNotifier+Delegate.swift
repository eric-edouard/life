import CaptureTypes
import Foundation
import Glance
import LifeNavigation
import LifeNotifications
import LifeThreadState
import LifeUI
import LifeWire
import OwnerSettings
import ServerAPI
import UIKit
import UserNotifications
import Wire

extension IncidentNotifier: UNUserNotificationCenterDelegate {
    /// On the main actor, as `didReceive`: suppresses system foreground banners/lists across notifications, updates
    /// visible destinations inline, and routes non-visible active events through `ToastHost` as one transient toast.
    func userNotificationCenter(
        _: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        let request = notification.request
        let content = request.content
        let info = content.userInfo
        let route = NotificationRoute(userInfo: info, title: content.title)
        let ring = ThreadNotification.reminder(in: info)
        let isLocalRing = LocalRing.due(in: info, delivered: notification.date) != nil && ring != nil
        let pairing = foregroundPairing?()
        let isPairingMismatched = !isPairingAllowed(userInfo: info)

        var isChatVisible = false
        var isCardVisible = false
        var didShowInlineRing = false

        if !isPairingMismatched, info[Self.resultKey] == nil {
            if isLocalRing, let ring {
                if isOnMainThread {
                    didShowInlineRing = await ringShown?(ring.id, notification.date) == true
                } else {
                    _ = await ringShown?(ring.id, notification.date)
                }
            } else {
                switch route {
                case .thread(let pushId, _, _, _):
                    if request.identifier != HeyLifeLocalFeedback.id {
                        await MainActor.run { HeyLifeLocalFeedback.clear() }
                        await threadArrived?(pushId)
                    }
                case .requestForOwner(let pushId, _, _, _, _):
                    let ref = OwnerRequestNotification.shownRef(in: info)
                    if let refreshCardInFront {
                        let visible = await refreshCardInFront(pushId, ref, info)
                        (isChatVisible, isCardVisible) = (visible.isChatVisible, visible.isCardVisible)
                    } else {
                        cardArrived?()
                    }
                case .chatMessage(_, let chatRef, _, _):
                    isChatVisible = isChatRefVisible?(chatRef) == true
                    if !isChatVisible {
                        cardArrived?()
                    }
                case .appointment, .exactAlert:
                    cardArrived?()
                case .hostMove:
                    hostMoveArrived?()
                case nil, .hostUpdate, .pendant, .removed, .chatMessagesRemoved:
                    break
                }
            }
        }

        guard pairing == foregroundPairing?(), isPairingAllowed(userInfo: info) else { return [] }
        let visibility =
            foregroundVisibility?()
            ?? (isPendantVisible: false, isHostUpdatesVisible: false, isSpokenListeningToastShown: false)
        let isHidden = isHiddenSubject?(route, info) == true
        if isHidden {
            center.removeDeliveredNotifications(withIdentifiers: [request.identifier])
            return []
        }
        let isPassiveChat = info[ChatMessageNotification.isPassiveKey] as? Bool == true
        // On Mac Catalyst, macOS invokes `willPresent` even while the app is unfocused/backgrounded: deliver native
        // banners instead of routing to an unseen in-window toast (UI spec §4).
        if PhoneServices.usesLocalChatNotifications, UIApplication.shared.applicationState != .active {
            let isQuiet = isPassiveChat || content.interruptionLevel == .passive
            return isQuiet ? [.banner, .list] : [.banner, .list, .sound]
        }
        let event = ForegroundNotificationRouter.Event(
            identifier: request.identifier,
            title: content.title,
            subtitle: content.subtitle,
            body: content.body,
            route: route,
            kind: info["kind"] as? String,
            cardRef: OwnerRequestNotification.shownRef(in: info),
            cardVersion: (info[ChatMessageNotification.newestIDKey] as? String)
                ?? OwnerRequestNotification.shownVersion(in: info),
            reminderID: ring?.id,
            isLocalRing: isLocalRing,
            isHeyLifeLocal: request.identifier == HeyLifeLocalFeedback.id,
            isMacReach: request.identifier == Self.macReachKey,
            isResultReplacement: info[Self.resultKey] != nil,
            isDraftReady: DraftReadyNotification.isDraftReady(info),
            isPairingMismatched: isPairingMismatched,
            isHiddenSubject: isHidden
        )
        let context = ForegroundNotificationRouter.Context(
            isOnMainThread: isOnMainThread,
            isChatDestinationVisible: isChatVisible,
            isCardDestinationVisible: isCardVisible,
            isPendantVisible: visibility.isPendantVisible,
            isHostUpdatesVisible: visibility.isHostUpdatesVisible,
            isSpokenListeningToastShown: visibility.isSpokenListeningToastShown,
            didShowInlineRing: didShowInlineRing
        )
        let decision = foregroundRouter.decide(event, context: context, now: .now)
        if let toast = decision.toast, !isPassiveChat {
            presentForegroundToast?(toast)
        }
        return decision.shouldPlaySystemSound ? [.sound] : []
    }

    private func isPairingAllowed(userInfo: [AnyHashable: Any]) -> Bool {
        let origin = userInfo[OwnerRequestNotification.lifeKey] as? String
        let client = userInfo[OwnerRequestNotification.pairingKey] as? String
        guard origin != nil || client != nil else { return true }
        return canHandlePairing?(origin, client) ?? true
    }

    /// On the main actor: iOS calls this method's completion when it returns, and UIKit throws (a crash) when that
    /// happens off the main thread.
    func userNotificationCenter(
        _: UNUserNotificationCenter, didReceive response: UNNotificationResponse
    ) async {
        let request = response.notification.request
        let userInfo = request.content.userInfo
        switch response.actionIdentifier {
        case UNNotificationDefaultActionIdentifier, DraftReadyNotification.edit, OwnerRequestNotification.fix,
            ThreadNotification.open:
            NotificationRoute(userInfo: userInfo, title: request.content.title).map { open?($0) }
        case UNNotificationDismissActionIdentifier: break
        case CalendarNotification.remove, CalendarNotification.openInCalendar:
            await calendar(response, userInfo: userInfo)
        case ChatMessageNotification.replyActionID, ChatMessageNotification.markReadActionID,
            ChatMessageNotification.muteActionID, ChatMessageNotification.unmuteActionID:
            let awake = Awake()
            awake.id = UIApplication.shared.beginBackgroundTask(withName: "chat notification action") { awake.end() }
            defer { awake.end() }
            let typed = (response as? UNTextInputNotificationResponse)?.userText
            await handleChatAction?(response.actionIdentifier, typed, userInfo)
        case let chosen where Self.isThreadAction(chosen):
            let awake = Awake()
            awake.id = UIApplication.shared.beginBackgroundTask(withName: "thread action") { awake.end() }
            defer { awake.end() }
            let asked = Self.threadAction(response)
            guard let action = asked, let route = NotificationRoute(userInfo: userInfo),
                await actOnThread?(action, route) == true
            else {
                let title =
                    switch asked {
                    case .stop: "Couldn’t confirm Stop"
                    case .reply: "Reply wasn’t sent"
                    case .reminder, .answer, nil: "Couldn’t save your answer"
                    }
                await replace(
                    request, userInfo: userInfo, with: (title, "Open Life to check this request."), subtitle: "")
                return
            }
            // His Done or Later is saved: an older notification of it must not offer them again.
            if case .reminder(let sent) = action { await answered(reminder: sent.id) }
        default: await answer(response, userInfo: userInfo)
        }
    }

    private static func isThreadAction(_ action: String) -> Bool {
        [ThreadNotification.reply, ThreadNotification.stop, ThreadNotification.done, ThreadNotification.later]
            .contains(action) || action.hasPrefix(ThreadNotification.answerPrefix)
    }

    /// Puts where his tapped answer stands in its notification's place.
    func say(_ standing: ThreadNotification.Standing, of tap: ThreadNotification.TappedAnswer) async {
        await tap.replace(on: center, as: standing, marking: [Self.resultKey: true])
    }

    /// What his tap on a thread notification asks; nil when a reminder's ring was not kept on it.
    private static func threadAction(_ response: UNNotificationResponse) -> ThreadNotification.Action? {
        if response.actionIdentifier.hasPrefix(ThreadNotification.answerPrefix) {
            return ThreadNotification.TappedAnswer(response.actionIdentifier, on: response.notification.request)
                .map { .answer($0) }
        }
        let ring = ThreadNotification.reminder(in: response.notification.request.content.userInfo)
        // Set by this phone: the answer says which time it was for, and its Later its own moment, to stand offline.
        let due = LocalRing.due(
            in: response.notification.request.content.userInfo, delivered: response.notification.date)
        let later = Date.now.addingTimeInterval(3600)
        return switch response.actionIdentifier {
        case ThreadNotification.stop: .stop
        case ThreadNotification.done: ring.map { .reminder(ReminderAnswer(.done, to: $0, due: due)) }
        case ThreadNotification.later: ring.map { .reminder(ReminderAnswer(.later, to: $0, at: later, due: due)) }
        default: .reply((response as? UNTextInputNotificationResponse)?.userText ?? "", about: ring?.title)
        }
    }

    /// He answered reminder `id` in the thread: its notification has nothing left to ask.
    func answered(reminder id: String) async {
        let shown = await center.deliveredNotifications().filter {
            ThreadNotification.reminder(in: $0.request.content.userInfo)?.id == id
        }
        center.removeDeliveredNotifications(withIdentifiers: shown.map(\.request.identifier))
    }

    /// An appointment's Open in Calendar (the app is in front: Calendar on its day), or its Remove, in the background:
    /// the notification is replaced by how it went, and a tap still opens Calendar on it. With no appointment kept (Life's
    /// read failed when it came), nothing is removed: it says so.
    private func calendar(_ response: UNNotificationResponse, userInfo: [AnyHashable: Any]) async {
        let request = response.notification.request
        let kept = (userInfo[CalendarNotification.appointmentKey] as? String)
            .flatMap { try? Appointment.parsed($0) }
        let life = userInfo[OwnerRequestNotification.lifeKey] as? String
        let client = userInfo[OwnerRequestNotification.pairingKey] as? String
        guard response.actionIdentifier == CalendarNotification.remove else {
            if canOpenAppointment?(life, client) == true, let url = kept?.calendarURL() {
                await UIApplication.shared.open(url)
            } else {
                let pushId = userInfo["pushId"] as? String ?? ""
                let keptRaw = userInfo[CalendarNotification.appointmentKey] as? String
                open?(.appointment(pushId, kept: keptRaw, life: life, client: client))
            }
            return
        }
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "appointment remove") { awake.end() }
        defer { awake.end() }
        var isRemoved = false
        if let kept, let removeAppointment { isRemoved = await removeAppointment(kept.id, life, client) }
        let words = CalendarNotification.afterRemove(isRemoved: isRemoved, line: kept?.line() ?? request.content.body)
        let content = UNMutableNotificationContent()
        (content.title, content.body) = words
        content.userInfo = userInfo
        content.categoryIdentifier = isRemoved ? "" : request.content.categoryIdentifier
        content.interruptionLevel = .passive
        try? await center.add(UNNotificationRequest(identifier: request.identifier, content: content, trigger: nil))
    }

    /// A card answered from its notification, with the app in the background: the same answer as its screen's, then
    /// the notification is replaced by how it went, in the result screen's words.
    private func answer(_ response: UNNotificationResponse, userInfo: [AnyHashable: Any]) async {
        let request = response.notification.request
        // Never the kept card as it is: it may be another pairing's (`OwnerRequestNotification.card`).
        let found: (requestForOwner: RequestForOwner, life: PairedLife)? =
            if case .requestForOwner(let pushId, let kept, let life, let client, _)? = NotificationRoute(
                userInfo: userInfo)
            {
                await card?(pushId, kept, life, client)
            } else { nil }
        let ownerRequest = found?.requestForOwner
        let typed = (response as? UNTextInputNotificationResponse)?.userText
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "owner request answer") { awake.end() }
        defer { awake.end() }
        let result: (word: String, line: String)
        if let ownerRequest, let changed = DraftReadyNotification.refusal(of: ownerRequest, in: userInfo) {
            // A chat-draft card read again with other bubbles than the notification showed: nothing is answered.
            result = (DraftDelivery.notSent.word, changed)
        } else if let found, let ownerRequest, let answer,
            let picked = OwnerRequestNotification.answer(response.actionIdentifier, typed: typed, to: ownerRequest),
            // An acting answer names the version the notification showed; with none stored, it opens the card.
            let answering = OwnerRequestNotification.bound(picked, shown: userInfo)
        {
            result = await answer(ownerRequest, answering, found.life)
        } else {
            result = (
                PhoneCopy.IncidentNotification.openToAnswer, PhoneCopy.IncidentNotification.answerFromNotification
            )
        }
        await replace(request, userInfo: userInfo, with: result, subtitle: ownerRequest?.title ?? "")
    }

    /// The answered notification, in its place: how it went. Still opens its card or chat when tapped; nothing it kept
    /// to answer with stays, so it offers no answers again.
    private func replace(
        _ request: UNNotificationRequest, userInfo: [AnyHashable: Any],
        with result: (word: String, line: String), subtitle: String
    )
        async
    {
        let content = UNMutableNotificationContent()
        content.title = result.word
        content.subtitle = subtitle
        content.body = result.line
        let shown = [
            OwnerRequestNotification.userInfoKey, ThreadNotification.answerKey, ThreadNotification.askTitleKey,
        ]
        content.userInfo = userInfo.filter { !shown.contains($0.key as? String ?? "") }
            .merging([Self.resultKey: true]) { $1 }
        content.threadIdentifier = request.content.threadIdentifier
        content.interruptionLevel = .passive
        try? await center.add(UNNotificationRequest(identifier: request.identifier, content: content, trigger: nil))
    }
}

/// A "Hey Life" ask as one local notification, replaced in place as it moves on, when iOS refused the app a Live
/// Activity (`HeyLifeLiveActivity`): the same words as the bubble (`HeyLifePresentation`). The first sounds; the
/// next ones replace it quietly. Once Life has an answer or an ended entry, Life's own `thread.*` push says it, so this
/// one goes (and goes when that push is shown, `willPresent`). Each one goes by itself `HeyLifeActivityStep.endStays`
/// after the last change it showed, so a false wake never leaves one for good.
