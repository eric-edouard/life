import AudioPipeline
import AudioToolbox
import Intents
import Wire
import CaptureTypes
import LifeNavigation
import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import Capture
import Foundation
import Glance
import Incidents
import OwnerSettings
import PendantProtocol
import ServerAPI
import UIKit
import UserNotifications

/// Local notifications: one per actionable capture incident (decided by `IncidentReducer`), changes made on the
/// Pendant itself (`PendantChangeReducer`). Never asks twice for
/// permission and posts nothing when denied.
final class IncidentNotifier: NSObject {
    /// Marks the notification that shows his answer's result: Life's push removing the answered card spares it.
    nonisolated static let resultKey = "lifeResult"
    nonisolated static let mutedChatResultCategoryID = "life.chat.message.muted"
    private static let stateKey = "incidentReducer"
    private static let changesKey = "pendantChanges"
    private static let macReachKey = "macReach"

    private let center = UNUserNotificationCenter.current()
    private let defaults: UserDefaults
    private var reducer: IncidentReducer
    private var changes: PendantChangeReducer
    private var macReach: MacReach
    private var foregroundRouter = ForegroundNotificationRouter()
    /// Opens what a tapped notification points to. Set by the capture store.
    var open: ((NotificationRoute) -> Void)?
    /// Whether this phone has a paired pendant; guards `phoneStorageLow` so it never routes to Pendant without one.
    var hasPendant: () -> Bool = { true }
    /// Whether another paired phone holds the pendant: local pendant alerts stay silent here.
    var isPendantElsewhere: () -> Bool = { false }
    /// A push of Life's cards arrived while the app is in front. Set by the capture store.
    var cardArrived: (() -> Void)?
    /// A `hostMove.started` push arrived while the app is in front: persist moving state without waiting for a tap.
    var hostMoveArrived: (() -> Void)?
    /// Refreshes visible destinations for an incoming card/draft push in foreground and reports whether its chat or
    /// card destination is already visible on screen. Set by the root view.
    var refreshCardInFront:
        (
            (_ pushId: String, _ ref: String?, _ userInfo: [AnyHashable: Any]) async -> (
                isChatVisible: Bool, isCardVisible: Bool
            )
        )?
    var foregroundPairing: (() -> Int)?
    /// A thread push arrived while the app is in front: returns once the thread shows it (`PushedExchange`),
    /// so its banner never comes first. Set by the app delegate.
    var threadArrived: ((_ pushId: String?) async -> Void)?
    /// Whether the main Life thread is currently visible on screen (active, no tab or overlay covering it).
    var isOnMainThread = false
    /// Current foreground visibility for non-thread destinations and active Hey Life toast state. Set by the root view.
    var foregroundVisibility:
        (() -> (isPendantVisible: Bool, isHostUpdatesVisible: Bool, isSpokenListeningToastShown: Bool))?
    /// Presents a foreground notification as one transient `ToastHost` toast. Set by the root view.
    var presentForegroundToast: ((ForegroundNotificationRouter.ToastSpec) -> Void)?
    /// Whether a notification stamped with `(life, client)` belongs to the currently paired Life (or is unstamped).
    var canHandlePairing: ((String?, String?) -> Bool)?
    /// V10 privacy hook: whether an incoming notification targets a hidden person, chat or matter.
    var isHiddenSubject: ((_ route: NotificationRoute?, _ userInfo: [AnyHashable: Any]) -> Bool)?
    /// This phone rang a reminder with the thread open: whether its row came within the wait. Set by the app delegate.
    var ringShown: ((_ reminder: String, _ rungAt: Date) async -> Bool)?
    /// Answers a card from its notification, the way its screen does, and says how it went. Set by the app delegate.
    /// It goes to the Life the card was found in (`PairedLife`), captured with the card.
    var answer: ((RequestForOwner, AnswerRequest, PairedLife) async -> (word: String, line: String))?
    /// The card a notification names, as the Life paired now has it (`LifeStore.notifiedCard`), asked before any
    /// answer from it. Set by the app delegate.
    var card:
        (
            (_ pushId: String, _ kept: String?, _ life: String?, _ client: String?) async -> (
                requestForOwner: RequestForOwner, life: PairedLife
            )?
        )?
    /// His Remove of an appointment Life added, from its notification, by its id and issuing pairing `(life, client)`:
    /// whether Life removed it. Set by the app delegate.
    var removeAppointment: ((String, String?, String?) async -> Bool)?
    /// Whether an appointment notification stamped with `(life, client)` belongs to the currently paired Life.
    var canOpenAppointment: ((String?, String?) -> Bool)?

    /// Life's cards: Reply… (a request's own words), the only action shown where the expanded notification isn't (the
    /// Watch, a collapsed one); the expanded one adds the card's one-tap answers (`NotificationContent`). Every answer
    /// asks for an unlocked phone or Watch.
    private static let cardCategory = UNNotificationCategory(
        identifier: OwnerRequestNotification.category,
        actions: [OwnerRequestNotification.replyAction, OwnerRequestNotification.laterAction],
        intentIdentifiers: [],
        options: [.hiddenPreviewsShowTitle])
    /// A card it can send from, whole draft as its text (`NotificationService`): Send and Later, on the Watch too.
    private static let sendCategory = UNNotificationCategory(
        identifier: OwnerRequestNotification.sendCategory,
        actions: [OwnerRequestNotification.sendAction, OwnerRequestNotification.laterAction],
        intentIdentifiers: [], options: [.hiddenPreviewsShowTitle])
    /// A card about who someone is: no Later or Reply… on the Watch or collapsed notification.
    private static let whoCategory = UNNotificationCategory(
        identifier: OwnerRequestNotification.whoCategory,
        actions: [], intentIdentifiers: [], options: [.hiddenPreviewsShowTitle])

    /// A sign-in card: Later alone, never Reply… (its form is in the app; it takes no words).
    private static let signInCategory = UNNotificationCategory(
        identifier: OwnerRequestNotification.signInCategory,
        actions: [OwnerRequestNotification.laterAction], intentIdentifiers: [], options: [.hiddenPreviewsShowTitle])

    /// Broken setup: Fix it alone, which opens the app on the fix.
    private static let fixCategory = UNNotificationCategory(
        identifier: OwnerRequestNotification.fixCategory,
        actions: [OwnerRequestNotification.fixAction], intentIdentifiers: [], options: [.hiddenPreviewsShowTitle])

    /// An appointment Life added: Remove (in the background) and Open in Calendar, under the expanded notification.
    private static let calendarCategory = UNNotificationCategory(
        identifier: CalendarNotification.category, actions: CalendarNotification.actions, intentIdentifiers: [])

    var actOnThread: ((ThreadNotification.Action, NotificationRoute) async -> Bool)?
    /// Handles Quick Reply, Mark as read, Mute 1h, and Unmute actions on an incoming chat message notification.
    var handleChatAction: ((String, String?, [AnyHashable: Any]) async -> Void)?
    /// Whether the Messaging list or the specific chat `chatRef` is already frontmost in the active window.
    var isChatRefVisible: ((String?) -> Bool)?

    private static let unreadChatCategory = UNNotificationCategory(
        identifier: ChatMessageNotification.unreadCategory,
        actions: [], intentIdentifiers: [], options: [.hiddenPreviewsShowTitle])
    private static let chatCategory = UNNotificationCategory(
        identifier: ChatMessageNotification.category,
        actions: [
            ChatMessageNotification.replyAction, ChatMessageNotification.markReadAction,
            ChatMessageNotification.muteAction,
        ], intentIdentifiers: [], options: [.hiddenPreviewsShowTitle])
    private static let readonlyChatCategory = UNNotificationCategory(
        identifier: ChatMessageNotification.readonlyCategory,
        actions: [ChatMessageNotification.markReadAction, ChatMessageNotification.muteAction],
        intentIdentifiers: [], options: [.hiddenPreviewsShowTitle])
    private static let readChatCategory = UNNotificationCategory(
        identifier: ChatMessageNotification.readCategory,
        actions: [ChatMessageNotification.replyAction, ChatMessageNotification.muteAction],
        intentIdentifiers: [], options: [.hiddenPreviewsShowTitle])
    private static let readReadonlyChatCategory = UNNotificationCategory(
        identifier: ChatMessageNotification.readReadonlyCategory,
        actions: [ChatMessageNotification.muteAction],
        intentIdentifiers: [], options: [.hiddenPreviewsShowTitle])
    private static let mutedChatResultCategory = UNNotificationCategory(
        identifier: mutedChatResultCategoryID,
        actions: [ChatMessageNotification.unmuteAction],
        intentIdentifiers: [], options: [.hiddenPreviewsShowTitle])

    private static let threadReply = ThreadNotification.replyAction(titled: "Reply")
    private static let threadStop = UNNotificationAction(
        identifier: ThreadNotification.stop, title: "Stop", options: [.authenticationRequired])
    /// A reminder's Done and Later answer in the background, on the Watch too.
    private static let reminderCategory = UNNotificationCategory(
        identifier: ThreadNotification.reminderCategory,
        actions: [
            UNNotificationAction(
                identifier: ThreadNotification.done, title: "Done", options: [.authenticationRequired]),
            UNNotificationAction(
                identifier: ThreadNotification.later, title: UICopy.later, options: [.authenticationRequired]),
            threadReply,
        ], intentIdentifiers: [], options: [.hiddenPreviewsShowTitle])
    private static let endedThreadCategory = UNNotificationCategory(
        identifier: ThreadNotification.endedCategory,
        actions: ThreadNotification.endedActions(openTitle: GlanceCopy.openLife), intentIdentifiers: [],
        options: [.hiddenPreviewsShowTitle])
    private static let threadCategory = UNNotificationCategory(
        identifier: ThreadNotification.category, actions: [threadReply, threadStop], intentIdentifiers: [],
        options: [.hiddenPreviewsShowTitle])

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        reducer =
            defaults.data(forKey: Self.stateKey).flatMap {
                try? JSONDecoder.json().decode(IncidentReducer.self, from: $0)
            }
            ?? IncidentReducer()
        changes =
            defaults.data(forKey: Self.changesKey).flatMap {
                try? JSONDecoder.json().decode(PendantChangeReducer.self, from: $0)
            } ?? PendantChangeReducer()
        macReach =
            defaults.data(forKey: Self.macReachKey).flatMap { try? JSONDecoder.json().decode(MacReach.self, from: $0) }
            ?? MacReach()
        super.init()
        // Must be set before launch finishes so a response that relaunched the app is delivered.
        center.delegate = self
        center.setNotificationCategories([
            Self.cardCategory, Self.sendCategory, Self.whoCategory, Self.signInCategory, Self.fixCategory,
            Self.calendarCategory, Self.threadCategory, Self.endedThreadCategory,
            Self.reminderCategory, Self.unreadChatCategory, Self.chatCategory, Self.readonlyChatCategory,
            Self.readChatCategory, Self.readReadonlyChatCategory, Self.mutedChatResultCategory,
        ])
    }

    /// The owner asked Life (app, Shortcut or control) to pause or resume: its outcome won't notify.
    func appRequested(_ intent: RecordingIntent) {
        changes.appRequested(intent, at: .now)
        defaults.set(try? JSONEncoder().encode(changes), forKey: Self.changesKey)
    }

    private var wasPendantElsewhere = false

    func update(_ status: CaptureStatus, phoneFreeBytes: Int64?, pagesWaitingOnOwner: Bool?) {
        if isPendantElsewhere() {
            if !wasPendantElsewhere {
                wasPendantElsewhere = true
                Task { await clearAllPendantAlerts() }
            }
            return
        }
        wasPendantElsewhere = false
        let now = Date.now
        let effects = reducer.reduce(
            status, phoneFreeBytes: phoneFreeBytes, settings: Settings.shared.alerts,
            pagesWaitingOnOwner: pagesWaitingOnOwner, now: now)
        if !effects.isEmpty {
            do { defaults.set(try JSONEncoder().encode(reducer), forKey: Self.stateKey) } catch { _ = report(error) }
        }
        let before = changes
        let changeEffects = changes.reduce(status, now: now)
        if changes != before { defaults.set(try? JSONEncoder().encode(changes), forKey: Self.changesKey) }
        guard !effects.isEmpty || !changeEffects.isEmpty else { return }
        Task { await perform(effects + changeEffects) }
    }

    /// True while a computer update is running and within its 10-minute quiet window: suppresses the 120s local
    /// "Your computer isn't answering" alarm until the 10-minute window elapses.
    var isUpdatingComputer: (() -> Bool)?

    /// Withdraws delivered `hostUpdate.available` notifications locally on the phone once the update starts,
    /// completes, or is dismissed.
    func withdrawHostUpdateNotifications() {
        let center = self.center
        Task {
            let delivered = await center.deliveredNotifications()
            let ids = delivered.compactMap { note -> String? in
                let info = note.request.content.userInfo
                if (info["kind"] as? String) == "hostUpdate.available" { return note.request.identifier }
                if case .hostUpdate = NotificationRoute(userInfo: info) { return note.request.identifier }
                return nil
            }
            guard !ids.isEmpty else { return }
            center.removeDeliveredNotifications(withIdentifiers: ids)
        }
    }

    /// A request to his paired Mac ended at `at`, with `error` or not: tells him once when it stops answering and once
    /// when it is back (`MacReach`), the second notification replacing the first, kept as told only once posted.
    func heard(_ error: (any Error)?, hasPath: Bool, at: Date) {
        if error != nil, isUpdatingComputer?() == true { return }
        let before = macReach
        let change = macReach.heard(error, hasPath: hasPath, at: at)
        if macReach != before { saveMacReach() }
        guard let change else { return }
        let content = UNMutableNotificationContent()
        switch change {
        case .down:
            content.title = GlanceCopy.yourComputerIsnTAnswering
            content.body = PhoneCopy.IncidentNotification.macUnreachableBody
        case .back:
            content.title = PhoneCopy.IncidentNotification.macBackTitle
            content.body = PhoneCopy.IncidentNotification.macBackBody
        }
        Task {
            guard await add(UNNotificationRequest(identifier: Self.macReachKey, content: content, trigger: nil)) else {
                return
            }
            macReach.told(change)
            saveMacReach()
        }
    }

    /// Another Mac was paired: what the last one did says nothing about it.
    func pairedAnotherMac() {
        macReach = MacReach()
        foregroundRouter.reset()
        saveMacReach()
    }

    private func saveMacReach() { defaults.set(try? JSONEncoder().encode(macReach), forKey: Self.macReachKey) }

    private func perform(_ effects: [IncidentEffect]) async {
        for effect in effects {
            switch effect {
            case .post(let alert):
                await add(UNNotificationRequest(identifier: alert.rawValue, content: content(alert), trigger: nil))
            case .schedule(let alert, let at):
                let trigger = UNTimeIntervalNotificationTrigger(
                    timeInterval: max(1, at.timeIntervalSinceNow), repeats: false)
                await add(UNNotificationRequest(identifier: alert.rawValue, content: content(alert), trigger: trigger))
            case .clear(let alert): await Self.remove(alert.rawValue, delivered: true)
            case .unschedule(let alert): await Self.remove(alert.rawValue, delivered: false)
            case .postReconnected(let pages):
                let content = content(.pendantReconnected)
                content.body =
                    switch pages {
                    case 0: PhoneCopy.IncidentNotification.catchUpAlreadyOnPhone
                    case let pages?: PhoneCopy.IncidentNotification.catchUpPages(pages)
                    case nil: PhoneCopy.IncidentNotification.catchUpMeanwhile
                    }
                let id = IncidentAlert.pendantReconnected.rawValue
                await add(UNNotificationRequest(identifier: id, content: content, trigger: nil))
            }
        }
    }

    /// These calls are synchronous IPC; on the main actor they once froze a cold launch, so they run off it.
    @concurrent nonisolated private static func remove(_ id: String, delivered: Bool) async {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [id])
        if delivered { center.removeDeliveredNotifications(withIdentifiers: [id]) }
    }

    private func clearAllPendantAlerts() async {
        for alert in IncidentAlert.allCases where alert != .phoneStorageLow {
            await Self.remove(alert.rawValue, delivered: true)
        }
    }

    /// A local receipt only. Never wait for sync or imply that a request was heard.
    internal func receivedPress(paused: Bool = false) {
        guard !isPendantElsewhere() else { return }
        let content: UNMutableNotificationContent = .init()
        content.title = PressCopy.pressed
        content.body = paused ? PressCopy.pausedNotification : ""
        content.userInfo["route"] = NotificationRoute.pendantRoute
        Task {
            await add(UNNotificationRequest(identifier: "pendantPress", content: content, trigger: nil))
        }
    }

    /// Whether it was posted.
    @discardableResult
    private func add(_ request: UNNotificationRequest) async -> Bool {
        let settings = await center.notificationSettings()
        guard [.authorized, .provisional, .ephemeral].contains(settings.authorizationStatus) else { return false }
        return (try? await center.add(request)) != nil
    }

    /// The known reason only; a lost connection is never reported as a battery or recording failure.
    private func content(_ alert: IncidentAlert) -> UNMutableNotificationContent {
        let content = UNMutableNotificationContent()
        switch alert {
        case .recordingStopped:
            content.title = PhoneCopy.IncidentNotification.recordingStoppedTitle
            content.body = PhoneCopy.IncidentNotification.recordingStoppedBody
        case .recordingControlFailed:
            content.title = PhoneCopy.IncidentNotification.recordingControlFailedTitle
            content.body = PhoneCopy.IncidentNotification.recordingControlFailedBody
        case .storageWriteFailed:
            content.title = PhoneCopy.IncidentNotification.storageWriteFailedTitle
            content.body = PhoneCopy.IncidentNotification.storageWriteFailedBody
        case .integrity:
            content.title = PhoneCopy.IncidentNotification.integrityTitle
            content.body = PhoneCopy.IncidentNotification.integrityBody
        case .pendantStorageLow:
            content.title = PhoneCopy.IncidentNotification.pendantStorageLowTitle
            content.body =
                switch CaptureStore.pairedKind {
                case .limitless: PhoneCopy.IncidentNotification.pendantStorageLowBody
                case .omi: PhoneCopy.IncidentNotification.pendantStorageLowReplacingBody
                }
        case .phoneStorageLow:
            content.title = PhoneCopy.IncidentNotification.phoneStorageLowTitle
            content.body = PhoneCopy.IncidentNotification.phoneStorageLowBody
        case .noContact:
            content.title = PhoneCopy.IncidentNotification.noContactTitle
            content.body = PhoneCopy.IncidentNotification.noContactBody
        case .batteryLow:
            content.title = PhoneCopy.IncidentNotification.batteryLowTitle
            content.body = PhoneCopy.IncidentNotification.batteryLowBody
        case .recordingPausedOnPendant:
            content.title = PhoneCopy.IncidentNotification.recordingPausedTitle
            content.body = PhoneCopy.IncidentNotification.recordingPausedBody
        case .recordingResumedOnPendant:
            content.title = PhoneCopy.IncidentNotification.recordingResumedTitle
            content.body = PhoneCopy.IncidentNotification.recordingResumedBody
        case .pendantDisconnected:
            // Its Bluetooth can stop advertising until restarted (docs/pendant.md, Button and lights). A restart keeps
            // every page; purple is a factory reset.
            content.title = PhoneCopy.IncidentNotification.pendantDisconnectedTitle
            content.body = PhoneCopy.IncidentNotification.pendantDisconnectedBody
        case .pendantReconnected:
            content.title = PhoneCopy.IncidentNotification.pendantReconnectedTitle
        }
        if alert != .phoneStorageLow || hasPendant() {
            content.userInfo["route"] = NotificationRoute.pendantRoute
        }
        return content
    }
}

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
@MainActor
enum HeyLifeLocalFeedback {
    nonisolated static let id = ThreadNotification.localWakeId
    private static var clearing: Task<Void, Never>?

    static func show(_ ask: SpokenAskState, isFirst: Bool) {
        switch ask.phase {
        case .answered, .entryEnded:
            clear()
            return
        case .listening, .transcribing, .answering, .ended: break
        }
        let shown = HeyLifePresentation(ask)
        let content = UNMutableNotificationContent()
        // Listening says what the wake's instant notification always said (the owner's words, 21 Dec 2026).
        (content.title, content.body) =
            ask.phase == .listening
            ? (HeyLifePresentation.heard, HeyLifePresentation.listening) : (shown.title, shown.subline ?? "Hey Life")
        if HeyLifeCue.shouldAttachWakeSound(for: ask, isFirst: isFirst) {
            content.sound = UNNotificationSound(named: UNNotificationSoundName(HeyLifeCue.Kind.wake.filename))
            content.interruptionLevel = .timeSensitive
        } else {
            content.interruptionLevel = .passive
        }
        content.userInfo = ThreadNotification.localWakeUserInfo
        let request = UNNotificationRequest(identifier: id, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request) { _ in
            // A local ask that could not be shown has no one else to tell.
        }
        clearing?.cancel()
        // Runs late if the app is suspended: on its next wake, which is the soonest anything of the app's can.
        clearing = Task {
            try? await Task.sleep(for: .seconds(HeyLifeActivityStep.endStays))
            if !Task.isCancelled { clear() }
        }
    }

    static func clear() {
        clearing?.cancel()
        clearing = nil
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [id])
    }
}

/// Distinct, quiet eyes-free audio cues for Hey Life transitions (wake heard, sent/on-it, answered, definitive failure).
/// Delegates routing/deduplication to `HeyLifeCueRouter` so local notifications and state transitions never double-play,
/// preserves quiet/Focus/notification-sound settings, never interrupts recording, and uses haptics only on the main thread.
@MainActor
enum HeyLifeCue {
    typealias Kind = HeyLifeCueRouter.Kind

    private static var router = HeyLifeCueRouter()
    private static var soundIDs: [Kind: SystemSoundID] = [:]
    private static var isNotificationSoundAllowed = true
    /// Live check for quiet ranges or active dictation (`SyncStore.isDictatingNow` / `LibraryStore.isQuietNow`).
    static var isQuietRange: (() -> Bool)?

    static func markPlayed(askID: UUID, kind: Kind) {
        router.markPlayed(askID: askID, kind: kind)
    }

    static func refreshNotificationSoundSetting() async {
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        isNotificationSoundAllowed =
            settings.authorizationStatus != .denied && settings.soundSetting != .disabled
    }

    static func shouldAttachWakeSound(for ask: SpokenAskState, isFirst: Bool) -> Bool {
        router.shouldAttachWakeSound(
            for: ask,
            isFirst: isFirst,
            isInForeground: UIApplication.shared.applicationState == .active,
            context: currentContext(isOnMainThread: false)
        )
    }

    static func follow(_ ask: SpokenAskState?, isOnMainThread: Bool) {
        switch router.follow(ask, context: currentContext(isOnMainThread: isOnMainThread)) {
        case .silent:
            return
        case .haptic(.light):
            Haptics.play(.light)
        case .haptic(.error):
            Haptics.play(.error)
        case .sound(let kind):
            play(kind)
        }
    }

    private static func currentContext(isOnMainThread: Bool) -> HeyLifeCueRouter.Context {
        let isFocused =
            INFocusStatusCenter.default.authorizationStatus == .authorized
            && INFocusStatusCenter.default.focusStatus.isFocused == true
        // The session keeps its record category after deactivation. Only a live lease means the mic is open.
        let isRecording = AudioSessionOwner.shared.isRecording
        let isQuiet = isFocused || !isNotificationSoundAllowed || (isQuietRange?() == true)
        return HeyLifeCueRouter.Context(
            isOnMainThread: isOnMainThread,
            isQuiet: isQuiet,
            isRecording: isRecording
        )
    }

    private static func play(_ kind: Kind) {
        if let existing = soundIDs[kind] {
            AudioServicesPlaySystemSound(existing)
            return
        }
        guard let url = Bundle.main.url(forResource: kind.rawValue, withExtension: "caf") else { return }
        var id: SystemSoundID = 0
        guard AudioServicesCreateSystemSoundID(url as CFURL, &id) == kAudioServicesNoError else { return }
        soundIDs[kind] = id
        AudioServicesPlaySystemSound(id)
    }
}
