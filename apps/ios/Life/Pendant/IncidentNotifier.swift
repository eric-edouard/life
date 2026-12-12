import Wire
import CaptureTypes
import LifeUI
import LifeWire
import Capture
import Foundation
import Incidents
import OwnerSettings
import ServerAPI
import UIKit
import UserNotifications

/// Local notifications: one per actionable capture incident (decided by `IncidentReducer`), changes made on the
/// Pendant itself (`PendantChangeReducer`). Never asks twice for
/// permission and posts nothing when denied.
final class IncidentNotifier: NSObject {
    /// Marks the notification that shows his answer's result: Life's push removing the answered card spares it.
    nonisolated static let resultKey = "lifeResult"
    private static let stateKey = "incidentReducer"
    private static let changesKey = "pendantChanges"
    private static let macReachKey = "macReach"

    private let center = UNUserNotificationCenter.current()
    private let defaults: UserDefaults
    private var reducer: IncidentReducer
    private var changes: PendantChangeReducer
    private var macReach: MacReach
    /// Opens what a tapped notification points to. Set by the capture store.
    var open: ((NotificationRoute) -> Void)?
    /// A push of Life's cards arrived while the app is in front. Set by the capture store.
    var cardArrived: (() -> Void)?
    /// Answers a card from its notification, the way its screen does, and says how it went. Set by the app delegate.
    /// It goes to the Life the card was found in (`PairedLife`), captured with the card.
    var answer: ((RequestForOwner, AnswerRequest, PairedLife) async -> (word: String, line: String))?
    /// The card a notification names, as the Life paired now has it (`LifeStore.notifiedCard`), asked before any
    /// answer from it. Set by the app delegate.
    var card:
        (
            (_ pushId: String, _ kept: String?, _ life: String?, _ client: String?) async -> (
                decision: RequestForOwner, life: PairedLife
            )?
        )?
    /// Sends a quick suggestion from its notification (`SuggestionNotificationAnswer`): its push id, the ids it kept
    /// and its pairing stamp `(life, client)`; says how it went. Set by the app delegate.
    var answerSuggestion:
        (
            (_ pushId: String, _ kept: DraftReadyNotification.Kept?, _ life: String?, _ client: String?) async -> (
                word: String, line: String
            )
        )?
    /// His Remove of an appointment Life added, from its notification, by its id and issuing pairing `(life, client)`:
    /// whether Life removed it. Set by the app delegate.
    var removeAppointment: ((String, String?, String?) async -> Bool)?
    /// Whether an appointment notification stamped with `(life, client)` belongs to the currently paired Life.
    var canOpenAppointment: ((String?, String?) -> Bool)?

    /// Life's cards: Reply… (a decision's own words), the only action shown where the expanded notification isn't (the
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

    /// A quick suggestion read (`NotificationService`): Send and Edit…, on the Watch too; as it came (the read failed),
    /// none: a tap opens the chat.
    private static let suggestionCategory = UNNotificationCategory(
        identifier: DraftReadyNotification.suggestionCategory, actions: [], intentIdentifiers: [])
    private static let suggestionSendCategory = UNNotificationCategory(
        identifier: DraftReadyNotification.suggestionSendCategory,
        actions: DraftReadyNotification.actions(isSuggestion: true), intentIdentifiers: [],
        options: [.hiddenPreviewsShowTitle])

    /// An appointment Life added: Remove (in the background) and Open in Calendar, under the expanded notification.
    private static let calendarCategory = UNNotificationCategory(
        identifier: CalendarNotification.category, actions: CalendarNotification.actions, intentIdentifiers: [])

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
            Self.cardCategory, Self.sendCategory, Self.whoCategory, Self.suggestionCategory,
            Self.suggestionSendCategory, Self.calendarCategory,
        ])
    }

    /// The owner asked Life (app, Shortcut or control) to pause or resume: its outcome won't notify.
    func appRequested(_ intent: RecordingIntent) {
        changes.appRequested(intent, at: .now)
        defaults.set(try? JSONEncoder().encode(changes), forKey: Self.changesKey)
    }

    func update(_ status: CaptureStatus, phoneFreeBytes: Int64?) {
        let effects = reducer.reduce(status, phoneFreeBytes: phoneFreeBytes, settings: Settings.shared.alerts)
        if !effects.isEmpty { defaults.set(try? JSONEncoder().encode(reducer), forKey: Self.stateKey) }
        let before = changes
        let changeEffects = changes.reduce(status, now: .now)
        if changes != before { defaults.set(try? JSONEncoder().encode(changes), forKey: Self.changesKey) }
        guard !effects.isEmpty || !changeEffects.isEmpty else { return }
        Task { await perform(effects + changeEffects) }
    }

    /// A request to his paired Mac ended at `at`, with `error` or not: tells him once when it stops answering and once
    /// when it is back (`MacReach`), the second notification replacing the first, kept as told only once posted.
    func heard(_ error: (any Error)?, hasPath: Bool, at: Date) {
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
            content.body = PhoneCopy.IncidentNotification.pendantStorageLowBody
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
        content.userInfo["route"] = NotificationRoute.pendantRoute
        return content
    }
}

extension IncidentNotifier: UNUserNotificationCenterDelegate {
    /// On the main actor, as `didReceive`: a card's push also has the inbox read again, and still presents as a native
    /// banner with sound and badge while Life is open.
    func userNotificationCenter(
        _: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        switch NotificationRoute(userInfo: notification.request.content.userInfo) {
        case nil, .appointment, .pendant, .suggestion: break
        default: await MainActor.run { cardArrived?() }
        }
        return [.banner, .list, .sound, .badge]
    }

    /// On the main actor: iOS calls this method's completion when it returns, and UIKit throws (a crash) when that
    /// happens off the main thread.
    func userNotificationCenter(
        _: UNUserNotificationCenter, didReceive response: UNNotificationResponse
    ) async {
        let request = response.notification.request
        switch response.actionIdentifier {
        case UNNotificationDefaultActionIdentifier, DraftReadyNotification.edit:
            NotificationRoute(userInfo: request.content.userInfo).map { open?($0) }
        case UNNotificationDismissActionIdentifier: break
        case CalendarNotification.remove, CalendarNotification.openInCalendar: await calendar(response)
        default: await answer(response)
        }
    }

    /// An appointment's Open in Calendar (the app is in front: Calendar on its day), or its Remove, in the background:
    /// the notification is replaced by how it went, and a tap still opens Calendar on it. With no appointment kept (Life's
    /// read failed when it came), nothing is removed: it says so.
    private func calendar(_ response: UNNotificationResponse) async {
        let request = response.notification.request
        let kept = (request.content.userInfo[CalendarNotification.appointmentKey] as? String)
            .flatMap { try? Appointment.parsed($0) }
        let life = request.content.userInfo[OwnerRequestNotification.lifeKey] as? String
        let client = request.content.userInfo[OwnerRequestNotification.pairingKey] as? String
        guard response.actionIdentifier == CalendarNotification.remove else {
            if canOpenAppointment?(life, client) == true, let url = kept?.calendarURL() {
                await UIApplication.shared.open(url)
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
        content.userInfo = request.content.userInfo
        content.categoryIdentifier = isRemoved ? "" : request.content.categoryIdentifier
        content.interruptionLevel = .passive
        try? await center.add(UNNotificationRequest(identifier: request.identifier, content: content, trigger: nil))
    }

    /// A card answered from its notification, with the app in the background: the same answer as its screen's, then
    /// the notification is replaced by how it went, in the result screen's words.
    private func answer(_ response: UNNotificationResponse) async {
        let request = response.notification.request
        if case .suggestion(let pushId, _, let life, let client)? = NotificationRoute(
            userInfo: request.content.userInfo)
        {
            await answerSuggestion(response, pushId: pushId, life: life, client: client)
            return
        }
        // Never the kept card as it is: it may be another pairing's (`OwnerRequestNotification.card`).
        let found: (decision: RequestForOwner, life: PairedLife)? =
            if case .decision(let pushId, let kept, let life, let client)? = NotificationRoute(
                userInfo: request.content.userInfo)
            {
                await card?(pushId, kept, life, client)
            } else { nil }
        let decision = found?.decision
        let typed = (response as? UNTextInputNotificationResponse)?.userText
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "decision answer") { awake.end() }
        defer { awake.end() }
        let result: (word: String, line: String)
        if let decision, let changed = DraftReadyNotification.refusal(of: decision, in: request.content.userInfo) {
            // A chat-draft card read again with other bubbles than the notification showed: nothing is answered.
            result = (DraftDelivery.notSent.word, changed)
        } else if let found, let decision, let answer,
            let answering = OwnerRequestNotification.answer(response.actionIdentifier, typed: typed, to: decision)
        {
            result = await answer(decision, answering, found.life)
        } else {
            result = (
                PhoneCopy.IncidentNotification.openToAnswer, PhoneCopy.IncidentNotification.answerFromNotification
            )
        }
        await replace(request, with: result, subtitle: decision?.title ?? "")
    }

    /// A quick suggestion's Send, in the background: asked and answered by the app delegate, then the notification is
    /// replaced by how it went.
    private func answerSuggestion(_ response: UNNotificationResponse, pushId: String, life: String?, client: String?)
        async
    {
        let request = response.notification.request
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "suggestion send") { awake.end() }
        defer { awake.end() }
        let kept = DraftReadyNotification.kept(in: request.content.userInfo)
        let result =
            if response.actionIdentifier == OwnerRequestNotification.send, let answerSuggestion {
                await answerSuggestion(pushId, kept, life, client)
            } else {
                (PhoneCopy.IncidentNotification.openToAnswer, PhoneCopy.IncidentNotification.answerFromNotification)
            }
        await replace(request, with: result, subtitle: "")
    }

    /// The answered notification, in its place: how it went. Still opens its card or chat when tapped; nothing it kept
    /// to answer with stays, so it offers no answers again.
    private func replace(_ request: UNNotificationRequest, with result: (word: String, line: String), subtitle: String)
        async
    {
        let content = UNMutableNotificationContent()
        content.title = result.word
        content.subtitle = subtitle
        content.body = result.line
        content.userInfo = request.content.userInfo.filter { $0.key as? String != OwnerRequestNotification.userInfoKey }
            .merging([Self.resultKey: true]) { $1 }
        content.threadIdentifier = request.content.threadIdentifier
        content.interruptionLevel = .passive
        try? await center.add(UNNotificationRequest(identifier: request.identifier, content: content, trigger: nil))
    }
}
