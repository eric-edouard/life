import LifeNotifications
import LifeTransport
import LifeWire
import Foundation
import MacLink
import UserNotifications

/// Rewrites a card's push ("Life needs your answer" and its `pushId`, `host/owner-request-push.ts`) with the card's own words, read
/// from Life (`read_pending_owner_requests`) with the app's pairing (`LifeToken`), and sets the app's badge from that same read (no push
/// carries a count any more, `apps/push-relay/push.ts`). Anything else, or any failure (offline, the Mac asleep, the card answered
/// meanwhile, the time iOS gives running out), shows the push as it came: it still opens its card (`NotificationRoute`,
/// which reads the same `pushId`). An appointment Life added (`life.calendar`) is written the same way from
/// `read_life_calendar_appointment`. The words are held first, then its sound is looked for (`NotificationSounds`): neither a
/// slow sound nor a missing one costs him the words.
/// The extension is called on SDK threads; pending is accessed only under lock and taken before delivery.
nonisolated final class NotificationService: UNNotificationServiceExtension, @unchecked Sendable {
    /// One session for the process: several pushes at once make one refresh.
    private static let api = MCPLifeAPI(
        client: MCPClient(
            session: LifeSession(
                store: LifeToken(defaults: AppGroup.defaults, destination: .phone), lockURL: AppGroup.refreshLock)))

    override init() {
        // This process's own role and secret, before the first request: the app's role runs beside it.
        MacLinkDialer.configure(role: .notification, secret: MacLinkSecret.read)
        // What the library records here (a read Life did not answer, a Mac link dropped) waits for the app to send it.
        AppEvents.sink = { AppGroup.keep(event: $0, $1) }
        super.init()
    }

    private struct Pending {
        let deliver: (UNNotificationContent) -> Void
        let original: UNNotificationContent
        let life: URL?
        let client: String?
        let target: PairingTarget
        var received = ContinuousClock.now
        /// Its words are Life's already: it waits for its sound, or a chat message's picture.
        var isWritten = false
    }
    /// The push waiting for its words, behind `lock`: the read and iOS's time limit end on any thread.
    private let lock = NSLock()
    private var pending: Pending?

    override func didReceive(
        _ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
    ) {
        let kind: String? = request.content.userInfo["kind"] as? String
        // Before any way out of here: a push whose read fails, times out or never starts offers no Stop either.
        let content = request.content.ended(kind: kind)
        // Read from the Life paired now and no other, and kept with that Life's origin and clientID: if unpaired when
        // the push arrives, stamp it as unpaired and deliver immediately so a subsequent pairing cannot enrich or
        // authorize actions on an old push.
        guard let endpoint = LifeToken(defaults: AppGroup.defaults, destination: .phone).load()?.endpoint else {
            // No pairing readable here (none, or its token unreadable): shown as it came, with no read at all.
            AppEvents.record("notification.fallback", ["push": kind ?? "card", "ms": "0", "reason": "unpaired"])
            contentHandler(content.stamped(life: nil, client: OwnerRequestNotification.unpairedStamp))
            return
        }
        let paired: URL = endpoint.origin
        let clientID: String = endpoint.clientID
        let fallback: UNNotificationContent = content.worded(kind: kind, life: paired, client: clientID)
        let target: PairingTarget = .init(endpoint)
        guard let pushId = request.content.userInfo["pushId"] as? String, kind != "exactAlert.matched" else {
            // Shown with no read of Life: a sound already here, or the default.
            contentHandler(fallback.sounding(kind: kind, for: target))
            return
        }
        lock.withLock {
            pending = Pending(
                deliver: contentHandler, original: fallback, life: paired, client: clientID, target: target)
        }
        if kind == "chat.message" || request.content.categoryIdentifier == ChatMessageNotification.unreadCategory {
            Task { await writeChatMessage(pushId: pushId, life: paired, client: clientID, target: target) }
            return
        }
        if request.content.categoryIdentifier == CalendarNotification.category {
            Task {
                let read = try? await NotificationReadRetry.run { timeout in
                    try await Self.api.readAppointment(.pushId(pushId), for: target, timeout: timeout)
                }
                await deliver(kind: "calendar.added", target: target) {
                    $0.written(byAppointment: read, life: paired, client: clientID)
                }
            }
            return
        }
        if request.content.categoryIdentifier == ThreadNotification.category || kind?.hasPrefix("thread.") == true {
            Task {
                let read: ThreadRead?
                var failure: String?
                do {
                    read = try await NotificationReadRetry.run { timeout in
                        try await Self.api.readLifeConversation(pushId: pushId, for: target, timeout: timeout)
                    }
                } catch {
                    read = nil
                    failure = MCPError.of(error).kind
                }
                recordThreadRead(push: kind, isEmpty: read?.entries.isEmpty != false, failure: failure)
                if let read, !read.entries.isEmpty {
                    ThreadNotificationCache.keep(
                        CachedThreadExchange(
                            pushId: pushId, origin: paired.absoluteString, clientID: clientID,
                            savedAt: .now, matchedEntryId: read.matchedEntryId, entries: read.entries),
                        in: AppGroup.defaults)
                    AppGroup.pingThreadCached()
                }
                let shown = read.flatMap { ThreadNotification.of(kind: kind, read: $0) }
                await deliver(
                    own: shown?.sound, kind: shown?.reminder == nil ? shown?.kind ?? kind : "reminder", target: target
                ) {
                    $0.written(byThread: read, kind: kind, life: paired, client: clientID)
                }
            }
            return
        }
        Task {
            let read = await OwnerRequestNotification.read(
                pushId: pushId, pairedWith: target
            ) { readTarget in
                try await NotificationReadRetry.run { timeout in
                    try await Self.api.readPendingOwnerRequests(pushId: pushId, for: readTarget, timeout: timeout)
                }
            }
            guard let card = read?.card else {
                finish(badge: read?.badge)
                return
            }
            await deliver(
                own: card.sound, kind: "requestForOwner.new", isDraftReady: card.draftReady != nil, target: target,
                write: { $0.written(by: card, life: read?.life, client: clientID, badge: read?.badge) },
                last: { NotificationFace.adding(card.face, to: $0, from: AppGroup.pictures) })
        }
    }

    /// A chat message's push: its words first, held for iOS's time limit to deliver, then the chat's picture in front of
    /// them. Neither a slow picture nor a refusal by iOS loses the words.
    private func writeChatMessage(pushId: String, life: URL, client: String, target: PairingTarget) async {
        let read: String
        do {
            read = try await NotificationReadRetry.run { timeout in
                try await Self.api.readChatNotification(pushId: pushId, chat: nil, for: target, timeout: timeout)
            }
        } catch {
            let error = MCPError.of(error)
            switch error {
            case .refused, .alreadyRemoved:
                recordChat("notification.fallback", ["reason": "refused"])
                deliver { $0.silencedChatRefusal(life: life, client: client) }
            default:
                recordChat("notification.fallback", ["reason": "unread", "kind": error.kind])
                deliver { $0.stamped(life: life, client: client).sounding(kind: "chat.message", for: target) }
            }
            return
        }
        let payload: ChatMessageNotificationPayload
        do {
            payload = try .parsed(read)
        } catch {
            recordChat("notification.fallback", ["reason": "unreadable"])
            deliver { $0.stamped(life: life, client: client).sounding(kind: "chat.message", for: target) }
            return
        }
        let sounds = AppGroup.notificationSounds
        let sound = sounds.sound(own: payload.sound, kind: "chat.message", for: target)
        hold {
            sounds.applying(
                sound, to: $0.written(byChatMessage: payload, raw: read, life: life, client: client))
        }
        async let isFetched = sounds.fetch(sound, from: Self.api, for: target)
        let found = await ChatNotificationPicture.find(
            for: payload, from: Self.api, target: target,
            fallbackColor: Palette.faceHues[Palette.faceHueIndex(of: payload.name)].color)
        _ = await isFetched
        let received = lock.withLock { pending?.received }
        deliver { written in
            let (content, outcome) = ChatNotificationPicture.adding(
                found, to: sounds.applying(sound, to: written), from: payload)
            recordChat("notification.written", outcome, since: received)
            return content
        }
    }

    override func serviceExtensionTimeWillExpire() {
        finish(badge: nil, timedOut: true)
    }

    /// Holds the push as `write` makes it, then delivers it with the sound chosen for it, read from Life when this phone
    /// lacks it. `last` is what must come after everything else (a face in front).
    private func deliver(
        own: String? = nil, kind: String?, isDraftReady: Bool = false, target: PairingTarget,
        write: (UNNotificationContent) -> UNNotificationContent,
        last: (UNNotificationContent) -> UNNotificationContent = { $0 }
    ) async {
        let sounds = AppGroup.notificationSounds
        let sound = sounds.sound(own: own, kind: kind, isDraftReady: isDraftReady, for: target)
        hold(write)
        await sounds.fetch(sound, from: Self.api, for: target)
        deliver { last(sounds.applying(sound, to: $0)) }
    }

    /// The push with no words of Life's, or out of time: delivered once, whichever of the read and the time limit comes
    /// first, with the words held if any, else as it came.
    /// A push shown as it came is a `notification.fallback` event: why (`timedOut`: iOS's time limit, `unread`: no card
    /// came back; the library's own events say why) and after how long, read with `bun run events notification`. Kept
    /// before the push is delivered: iOS may end the extension right after.
    private func finish(badge: Int?, timedOut: Bool = false) {
        guard let held = take() else { return }
        let kind = held.original.userInfo["kind"] as? String
        if held.isWritten {
            // Out of time on the picture or the sound alone: the words are there.
            if kind == "chat.message" {
                recordChat("notification.written", ["picture": "timedOut", "front": "no"], since: held.received)
            } else {
                AppEvents.record(
                    "notification.written",
                    ["push": kind ?? "card", "sound": "timedOut", "ms": Self.milliseconds(since: held.received)])
            }
            held.deliver(held.original)
            return
        }
        AppEvents.record(
            "notification.fallback",
            [
                "push": kind == "chat.message" ? "chat" : kind ?? "card",
                "reason": timedOut ? "timedOut" : "unread",
                "ms": Self.milliseconds(since: held.received),
            ])
        held.deliver(
            held.original.stamped(life: held.life, client: held.client, badge: badge)
                .sounding(kind: kind, for: held.target))
    }

    private static func milliseconds(since start: ContinuousClock.Instant) -> String {
        String(Int((ContinuousClock.now - start) / .milliseconds(1)))
    }

    /// How a thread push's read went, before it is delivered (iOS may end the extension right after), while iOS's time
    /// limit has not already delivered it (`finish` records that one, `timedOut`): `notification.written` with its
    /// seconds, or `notification.fallback` with why (`unread`: the read failed, `kind` from `MCPError`; `empty`: Life
    /// had no such entry). Ids and counts only, never words; read with `bun run events notification`.
    private func recordThreadRead(push kind: String?, isEmpty: Bool, failure: String?) {
        guard let received = lock.withLock({ pending?.received }) else { return }
        let ms = String(Int((ContinuousClock.now - received) / .milliseconds(1)))
        let push = kind ?? "thread"
        guard isEmpty else {
            AppEvents.record("notification.written", ["push": push, "ms": ms])
            return
        }
        AppEvents.record(
            "notification.fallback",
            ["push": push, "ms": ms, "reason": failure == nil ? "empty" : "unread", "kind": failure ?? "none"])
    }

    /// How a chat message's push went: ids and counts only, never words or names (`bun run events notification`).
    private func recordChat(_ event: String, _ fields: [String: String], since: ContinuousClock.Instant? = nil) {
        guard let received = since ?? lock.withLock({ pending?.received }) else { return }
        let ms = String(Int((ContinuousClock.now - received) / .milliseconds(1)))
        AppEvents.record(event, fields.merging(["push": "chat", "ms": ms]) { _, own in own })
    }

    /// Keeps the push as `write` makes it, still undelivered.
    private func hold(_ write: (UNNotificationContent) -> UNNotificationContent) {
        lock.withLock {
            guard let held = pending else { return }
            pending = Pending(
                deliver: held.deliver, original: write(held.original), life: held.life, client: held.client,
                target: held.target, received: held.received, isWritten: true)
        }
    }

    /// Delivers the push as `write` makes it of what came, once; the time limit delivers it as it came.
    private func deliver(_ write: (UNNotificationContent) -> UNNotificationContent) {
        guard let held = take() else { return }
        held.deliver(write(held.original))
    }

    /// The push waiting, taken once: whichever of the read and the time limit comes first.
    private func take() -> Pending? {
        lock.withLock {
            defer { pending = nil }
            return pending
        }
    }
}

extension UNNotificationContent {
    /// The sound he chose for `kind`, if this phone holds it already: nothing is read from Life.
    nonisolated fileprivate func sounding(kind: String?, for target: PairingTarget) -> UNNotificationContent {
        let sounds = AppGroup.notificationSounds
        return sounds.applying(sounds.sound(own: nil, kind: kind, for: target), to: self)
    }

    /// An answered or failed push under the category of what has ended (`ThreadNotification.category(ofPush:)`).
    nonisolated fileprivate func ended(kind: String?) -> UNNotificationContent {
        guard let category = ThreadNotification.category(ofPush: kind),
            let content = mutableCopy() as? UNMutableNotificationContent
        else { return self }
        content.categoryIdentifier = category
        return content
    }

    nonisolated fileprivate func worded(kind: String?, life: URL?, client: String?) -> UNNotificationContent {
        guard let life, let client,
            let words = NotificationWording.read(kind: kind, origin: life, client: client, defaults: AppGroup.defaults),
            let content = mutableCopy() as? UNMutableNotificationContent
        else { return self }
        content.title = words.title(of: title)
        content.body = words.body(of: body)
        return content
    }

    /// Stamps a fallback notification with the receipt-time pairing `(life, client)` so a same-Mac re-pair never
    /// authorizes actions from an offline or timed-out push.
    /// `badge`: the count waiting on him when it was read but the card is gone, so an answered card's push still corrects it.
    nonisolated fileprivate func stamped(life: URL?, client: String?, badge: Int? = nil) -> UNNotificationContent {
        guard life != nil || client != nil || badge != nil, let content = mutableCopy() as? UNMutableNotificationContent
        else {
            return self
        }
        content.userInfo[OwnerRequestNotification.lifeKey] = life?.absoluteString
        content.userInfo[OwnerRequestNotification.pairingKey] = client
        if let badge { content.badge = NSNumber(value: badge) }
        return content
    }

    /// An incoming chat message push rewritten locally from `read_chat_notification`, preserving ids-only relay privacy
    /// and stamping receipt-time `(life, client)` pairing so re-pairing never authorizes actions on an old push.
    nonisolated fileprivate func written(
        byChatMessage payload: ChatMessageNotificationPayload, raw: String, life: URL?, client: String?
    ) -> UNNotificationContent {
        guard let content = mutableCopy() as? UNMutableNotificationContent else { return self }
        let copy = ChatMessageNotification.formatted(payload)
        content.title = copy.title
        content.body = copy.body
        content.threadIdentifier = payload.pushId
        if payload.isAlreadyRead {
            content.interruptionLevel = .passive
            content.sound = nil
            content.categoryIdentifier =
                payload.canSend ? ChatMessageNotification.readCategory : ChatMessageNotification.readReadonlyCategory
            content.userInfo[ChatMessageNotification.isPassiveKey] = true
        } else {
            content.categoryIdentifier =
                payload.canSend ? ChatMessageNotification.category : ChatMessageNotification.readonlyCategory
            if content.interruptionLevel == .passive {
                content.userInfo[ChatMessageNotification.isPassiveKey] = true
            }
        }
        content.userInfo[ChatMessageNotification.userInfoKey] = raw
        content.userInfo[ChatMessageNotification.chatRefKey] = payload.chatRef
        if let newest = payload.messages.last?.id {
            content.userInfo[ChatMessageNotification.newestIDKey] = newest
        }
        content.userInfo[OwnerRequestNotification.lifeKey] = life?.absoluteString
        content.userInfo[OwnerRequestNotification.pairingKey] = client
        return content
    }

    /// Authoritative refusal (hidden or deleted chat): never buzz with an active alert.
    nonisolated fileprivate func silencedChatRefusal(life: URL?, client: String?) -> UNNotificationContent {
        guard let content = mutableCopy() as? UNMutableNotificationContent else { return self }
        content.interruptionLevel = .passive
        content.sound = nil
        content.userInfo[ChatMessageNotification.isPassiveKey] = true
        content.userInfo[OwnerRequestNotification.lifeKey] = life?.absoluteString
        content.userInfo[OwnerRequestNotification.pairingKey] = client
        return content
    }

    /// An appointment's push with its words ("Added to your calendar", then its title, day and time), the appointment
    /// kept for Remove and Open in Calendar with its issuing pairing `(life, client)`; stamped fallback on read failure.
    nonisolated fileprivate func written(
        byAppointment read: String?, life: URL?, client: String?
    ) -> UNNotificationContent {
        guard let read, let appointment = try? Appointment.parsed(read),
            let content = mutableCopy() as? UNMutableNotificationContent
        else { return stamped(life: life, client: client) }
        content.title = CalendarNotification.added
        content.body = appointment.line()
        content.userInfo[CalendarNotification.appointmentKey] = read
        content.userInfo[OwnerRequestNotification.lifeKey] = life?.absoluteString
        content.userInfo[OwnerRequestNotification.pairingKey] = client
        return content.worded(kind: "calendar.added", life: life, client: client)
    }

    /// A spoken/thread notification rewritten locally with a concise private preview and the exact `threadEntryId`,
    /// keeping owner text out of APNs/relay. Falls back cleanly to the generic stamped alert if unreachable.
    nonisolated fileprivate func written(
        byThread read: ThreadRead?, kind: String?, life: URL?, client: String?
    ) -> UNNotificationContent {
        // Clear any instant local "On it." wake alert or "Pendant button pressed" receipt so the real Mac push replaces it.
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: [
            ThreadNotification.localWakeId, "pendantPress",
        ])
        guard let read,
            let preview: ThreadNotification = .of(kind: kind, read: read),
            let content = mutableCopy() as? UNMutableNotificationContent
        else { return stamped(life: life, client: client) }
        content.title = preview.title
        content.body = preview.body
        if preview.kind != "thread.heard" { content.categoryIdentifier = ThreadNotification.endedCategory }
        content.userInfo[ThreadNotification.entryIdKey] = preview.entryId
        content.userInfo[ThreadNotification.holderKey] = preview.holderId
        content.userInfo[ThreadNotification.answerKey] = preview.answer
        content.userInfo[ThreadNotification.askTitleKey] = preview.askTitle
        content.userInfo[OwnerRequestNotification.lifeKey] = life?.absoluteString
        content.userInfo[OwnerRequestNotification.pairingKey] = client
        if let reminder = preview.reminder {
            content.categoryIdentifier = ThreadNotification.reminderCategory
            content.userInfo[ThreadNotification.reminderKey] = reminder
            // Its title is what he asked to be told, never a wording of Life's.
            return content
        }
        return content.worded(kind: preview.kind, life: life, client: client)
    }

    /// This push with the card's words, its matter's thread, the card kept for the expanded view and the answer (a
    /// chat-draft card: its draft-ready ids alone, `OwnerRequestNotification.kept`), and the badge its read gave (`nil`: the app's own count stands).
    nonisolated fileprivate func written(
        by card: OwnerRequestNotification, life: URL?, client: String?, badge: Int?
    ) -> UNNotificationContent {
        guard let content = mutableCopy() as? UNMutableNotificationContent else { return self }
        content.title = card.title
        if card.draftReady != nil, let life, let client {
            content.title = card.displayTitle(
                using: NotificationWording.read(
                    kind: "requestForOwner.new", origin: life, client: client,
                    defaults: AppGroup.defaults, isDraftReady: true))
        }
        content.subtitle = card.subtitle
        content.body = card.body
        content.threadIdentifier = card.thread
        content.categoryIdentifier = card.category
        for (key, value) in card.kept { content.userInfo[key] = value }
        content.userInfo[OwnerRequestNotification.lifeKey] = life?.absoluteString
        content.userInfo[OwnerRequestNotification.pairingKey] = client
        content.badge = badge.map { NSNumber(value: $0) }
        return content
    }
}
