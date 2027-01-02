import Wire
import CaptureTypes
import LifeNavigation
import LifeNotifications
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
    static let macReachKey = "macReach"

    let center = UNUserNotificationCenter.current()
    private let defaults: UserDefaults
    private var reducer: IncidentReducer
    private var changes: PendantChangeReducer
    private var macReach: MacReach
    var foregroundRouter = ForegroundNotificationRouter()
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
