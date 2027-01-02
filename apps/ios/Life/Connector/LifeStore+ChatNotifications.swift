import Foundation
import LifeMessaging
import LifeTransport
import LifeUI
import LifeWire
import MacLink
import UserNotifications

extension LifeStore {
    /// Removes delivered incoming chat message notifications named in `chat.messages.removed`, sparing `chat-result/*`
    /// action feedback notices (UI spec §0.3).
    nonisolated static func removeChatNotifications(named gone: Set<String>) async {
        guard !gone.isEmpty else { return }
        #if DEBUG
            if E2E.isOn { return }
        #endif
        let center = UNUserNotificationCenter.current()
        let shown = await center.deliveredNotifications().filter { notification in
            let isResult =
                notification.request.identifier.hasPrefix(ChatMessageNotification.resultPrefix)
                || notification.request.content.userInfo[IncidentNotifier.resultKey] != nil
            return NotificationRoute.isTakenByChatRemoval(
                notification.request.content.userInfo, by: gone, isResult: isResult)
        }
        center.removeDeliveredNotifications(withIdentifiers: shown.map(\.request.identifier))
    }

    /// Mac Catalyst local notifications driven strictly by server-filtered `chat.changed` facts carrying `notify`
    /// (zero filter duplication in Swift).
    func postLocalChatNotifications(for facts: [ChatChanged]) async {
        guard let paired = pairedLife else { return }
        // Deduplicate by chat ref, keeping the loudest level in the batch.
        var byChat: [ChatRef: String] = [:]
        for fact in facts {
            guard let chat = fact.chat, let level = fact.notify else { continue }
            let existing = byChat[chat]
            if existing == "time-sensitive" { continue }
            if level == "time-sensitive" || existing == nil || (existing == "passive" && level == "active") {
                byChat[chat] = level
            }
        }
        for (chatRef, level) in byChat {
            let raw: String
            let payload: ChatMessageNotificationPayload
            do {
                raw = try await api.readChatNotification(
                    pushId: nil, chat: chatRef.description, for: paired.target, timeout: 10)
                payload = try ChatMessageNotificationPayload.parsed(raw)
            } catch {
                continue
            }
            guard !payload.isAlreadyRead else { continue }
            let copy = ChatMessageNotification.formatted(payload)
            let content = UNMutableNotificationContent()
            content.title = copy.title
            content.body = copy.body
            content.threadIdentifier = payload.pushId
            content.categoryIdentifier =
                payload.canSend ? ChatMessageNotification.category : ChatMessageNotification.readonlyCategory
            switch level {
            case "passive":
                content.interruptionLevel = .passive
            case "time-sensitive":
                content.interruptionLevel = .timeSensitive
                content.sound = .default
            default:
                content.interruptionLevel = .active
                content.sound = .default
            }
            var info: [AnyHashable: Any] = [
                "kind": "chat.message",
                "pushId": payload.pushId,
                ChatMessageNotification.userInfoKey: raw,
                ChatMessageNotification.chatRefKey: payload.chatRef,
                OwnerRequestNotification.lifeKey: paired.target.origin.absoluteString,
            ]
            if let clientID = paired.target.clientID {
                info[OwnerRequestNotification.pairingKey] = clientID
            }
            if let newest = payload.messages.last?.id {
                info[ChatMessageNotification.newestIDKey] = newest
            }
            if level == "passive" {
                info[ChatMessageNotification.isPassiveKey] = true
            }
            content.userInfo = info
            let sounds = AppGroup.notificationSounds
            let sound = sounds.sound(own: payload.sound, kind: "chat.message", for: paired.target)
            async let isFetched = sounds.fetch(sound, from: api, for: paired.target)
            let found = await ChatNotificationPicture.find(
                for: payload, from: api, target: paired.target,
                fallbackColor: Palette.faceHues[Palette.faceHueIndex(of: payload.name)].color)
            _ = await isFetched
            let (faced, outcome) = ChatNotificationPicture.adding(
                found, to: sounds.applying(sound, to: content), from: payload)
            AppEvents.record("notification.written", outcome.merging(["push": "chat"]) { own, _ in own })
            do {
                try await UNUserNotificationCenter.current().add(
                    UNNotificationRequest(identifier: payload.pushId, content: faced, trigger: nil))
            } catch {
                continue
            }
        }
    }

    /// Mac Catalyst: clears local chat banners when a `receipt` or `marks` fact shows the chat is now read/muted.
    func dismissLocalChatNotificationsIfRead(for facts: [ChatChanged]) async {
        guard let paired = pairedLife else { return }
        let chats = Set(facts.compactMap(\.chat))
        guard !chats.isEmpty else { return }
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications()
        let deliveredByRef: [String: [String]] = Dictionary(
            grouping: delivered.compactMap { n -> (String, String)? in
                guard !n.request.identifier.hasPrefix(ChatMessageNotification.resultPrefix),
                    let ref = n.request.content.userInfo[ChatMessageNotification.chatRefKey] as? String
                else { return nil }
                return (ref, n.request.identifier)
            },
            by: \.0
        ).mapValues { $0.map(\.1) }

        for chat in chats {
            guard let ids = deliveredByRef[chat.description], !ids.isEmpty else { continue }
            let payload: ChatMessageNotificationPayload
            do {
                let raw = try await api.readChatNotification(
                    pushId: nil, chat: chat.description, for: paired.target, timeout: 10)
                payload = try ChatMessageNotificationPayload.parsed(raw)
            } catch {
                continue
            }
            if payload.isAlreadyRead {
                center.removeDeliveredNotifications(withIdentifiers: ids)
            }
        }
    }

    /// Resolves a tapped chat notification to its `ChatRef` (falling back to `read_chat_notification` if needed).
    func resolveNotifiedChat(pushId: String, chatRef: String?, origin: String?, client: String?) async -> ChatRef? {
        guard let paired = pairedLife, !PairingStamp(life: origin, client: client).isMismatched(paired) else {
            return nil
        }
        if let chatRef, let parsed = ChatRef(chatRef) { return parsed }
        do {
            let raw = try await api.readChatNotification(
                pushId: pushId, chat: nil, for: paired.target, timeout: 10)
            let payload = try ChatMessageNotificationPayload.parsed(raw)
            return ChatRef(payload.chatRef)
        } catch {
            return nil
        }
    }

    /// Handles `Reply`, `Mark as read`, `Mute for 1 hour`, and `Unmute` on an incoming chat notification.
    /// Every action verifies the receipt-time pairing stamp `(life, client)` and sends strictly through the owner's
    /// typed-card send path (never auto-retried; results posted under `chat-result/<pushId>`).
    func handleChatNotificationAction(
        actionID: String, userText: String?, userInfo: [AnyHashable: Any]
    ) async {
        let origin = userInfo[OwnerRequestNotification.lifeKey] as? String
        let client = userInfo[OwnerRequestNotification.pairingKey] as? String
        let pushId = userInfo["pushId"] as? String ?? ""
        guard let paired = pairedLife, !PairingStamp(life: origin, client: client).isMismatched(paired) else {
            await sayRefused(actionID, typed: userText, pushId: pushId)
            return
        }
        let payload = ChatMessageNotification.payload(in: userInfo)
        let refString = payload?.chatRef ?? (userInfo[ChatMessageNotification.chatRefKey] as? String)
        guard let refString, let chatRef = ChatRef(refString) else { return }
        let chatName = payload?.name ?? ""
        let newestRef = payload?.messages.last.flatMap { MessageRef($0.id) }
        let center = UNUserNotificationCenter.current()

        switch actionID {
        case ChatMessageNotification.replyActionID:
            let trimmed = (userText ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return }
            let card = OwnerComposedMessage(
                chat: chatRef,
                bubbles: [ComposerBubble.Outgoing(text: trimmed, translation: nil)],
                composed: [ComposerBubble(words: trimmed)],
                seenUpTo: newestRef)
            do {
                let submitted = try await api.submitOwnerComposedMessage(card, for: paired.target)
                // Only the answer below sends: a pairing that changed before it proves nothing went.
                guard pairedLife?.generation == paired.generation else {
                    await sayRefused(actionID, typed: trimmed, pushId: pushId)
                    return
                }
                let request = AnswerRequest(
                    ref: submitted.ref, options: [OwnerComposedMessage.send], cardVersion: submitted.cardVersion)
                let ended = await answer(request, for: paired, delivery: .sendNow)
                // `.idle`: what `answer` returns when another pairing began during the send.
                let isSamePairing = ended != .idle && pairedLife?.generation == paired.generation
                await Self.removeChatNotifications(named: [pushId])
                guard isSamePairing else {
                    await postWithoutChat(
                        ChatMessageNotification.endedElsewhere(ended, typed: trimmed, isPaired: pairedLife != nil),
                        pushId: pushId)
                    return
                }
                switch DraftDelivery(ended) {
                case .sent:
                    await postChatActionResult(
                        pushId: pushId, chatRef: chatRef, title: "Sent", subtitle: chatName,
                        body: trimmed, passive: true, category: "", userInfo: userInfo)
                case .mayHaveGone:
                    let app = payload?.networkLabel ?? NetworkName.name(chatRef.source)
                    await postChatActionResult(
                        pushId: pushId, chatRef: chatRef, title: "May have gone", subtitle: chatName,
                        body: "It may have gone. \(app) didn’t confirm it.", passive: false, category: "",
                        userInfo: userInfo)
                default:
                    let why: String =
                        if case .failed(let failure, _) = ended { failure.reason } else { "Couldn’t send right now." }
                    await postChatActionResult(
                        pushId: pushId, chatRef: chatRef, title: "Not sent", subtitle: chatName,
                        body: "\(why)\nYou wrote: “\(trimmed)”", passive: false, category: "", userInfo: userInfo)
                }
            } catch {
                guard pairedLife?.generation == paired.generation else {
                    await sayRefused(actionID, typed: trimmed, pushId: pushId)
                    return
                }
                let why = MCPError.of(error).reason
                await postChatActionResult(
                    pushId: pushId, chatRef: chatRef, title: "Not sent", subtitle: chatName,
                    body: "\(why)\nYou wrote: “\(trimmed)”", passive: false, category: "", userInfo: userInfo)
            }

        case ChatMessageNotification.markReadActionID:
            let change = ChatMarksChange(
                .chats([.init(chatRef, readInLifeThrough: newestRef)]), markedUnread: false)
            do {
                _ = try await api.changeLocalChatState(change)
            } catch {
                // Best-effort local read mark.
            }
            if messaging.list.read.value == nil {
                await messaging.list.refresh()
            }
            let reach = messaging.list.read.value?.networkReach.first { $0.source == chatRef.source }
            let receiptsOn = reach.map { messaging.list.isOn(.readReceipts, in: $0) }
            if let act = ChatAct.read(newestRef, in: chatRef, isOn: receiptsOn, isTaken: reach?.takes[.readReceipts]) {
                do {
                    _ = try await api.actInChat(act)
                } catch {
                    // Best-effort read receipt when enabled.
                }
            }
            await Self.removeChatNotifications(named: [pushId])

        case ChatMessageNotification.muteActionID:
            let until = Date.now.addingTimeInterval(3600)
            let change = ChatMarksChange(.chats([.init(chatRef)]), mutedUntil: .set(.until(until)))
            do {
                _ = try await api.changeLocalChatState(change)
                await Self.removeChatNotifications(named: [pushId])
                let time = until.formatted(date: .omitted, time: .shortened)
                await postChatActionResult(
                    pushId: pushId, chatRef: chatRef, title: "Muted until \(time)", subtitle: chatName,
                    body: "No notifications or reply drafts until then.", passive: true,
                    category: IncidentNotifier.mutedChatResultCategoryID, userInfo: userInfo)
            } catch {
                await postChatActionResult(
                    pushId: pushId, chatRef: chatRef, title: "Couldn’t mute", subtitle: chatName,
                    body: "Open Life to try again.", passive: false, category: "", userInfo: userInfo)
            }

        case ChatMessageNotification.unmuteActionID:
            let change = ChatMarksChange(.chats([.init(chatRef)]), mutedUntil: .clear)
            do {
                _ = try await api.changeLocalChatState(change)
                center.removeDeliveredNotifications(
                    withIdentifiers: [ChatMessageNotification.resultIdentifier(for: pushId)])
            } catch {
                await postChatActionResult(
                    pushId: pushId, chatRef: chatRef, title: "Couldn’t unmute", subtitle: chatName,
                    body: "Open Life to try again.", passive: false, category: "", userInfo: userInfo)
            }

        default:
            break
        }
    }

    private func sayRefused(_ actionID: String, typed: String?, pushId: String) async {
        await postWithoutChat(
            ChatMessageNotification.refused(actionID, typed: typed, isPaired: pairedLife != nil), pushId: pushId)
    }

    /// Names no chat and carries no pairing, so a tap opens Life alone: that chat's address may be another's here.
    private func postWithoutChat(_ words: (title: String, body: String)?, pushId: String) async {
        guard let words else { return }
        let content = UNMutableNotificationContent()
        (content.title, content.body) = words
        content.sound = .default
        do {
            try await UNUserNotificationCenter.current().add(
                UNNotificationRequest(
                    identifier: ChatMessageNotification.resultIdentifier(for: pushId), content: content, trigger: nil))
        } catch {
            // Best-effort, as every result.
        }
    }

    private func postChatActionResult(
        pushId: String, chatRef: ChatRef, title: String, subtitle: String, body: String,
        passive: Bool, category: String, userInfo: [AnyHashable: Any]
    ) async {
        let content = UNMutableNotificationContent()
        content.title = title
        content.subtitle = subtitle
        content.body = body
        content.categoryIdentifier = category
        content.threadIdentifier = pushId
        content.interruptionLevel = passive ? .passive : .active
        if !passive { content.sound = .default }
        var info: [AnyHashable: Any] = [
            "kind": "chat.message",
            "pushId": pushId,
            ChatMessageNotification.chatRefKey: chatRef.description,
            IncidentNotifier.resultKey: true,
        ]
        if let life = userInfo[OwnerRequestNotification.lifeKey] {
            info[OwnerRequestNotification.lifeKey] = life
        }
        if let client = userInfo[OwnerRequestNotification.pairingKey] {
            info[OwnerRequestNotification.pairingKey] = client
        }
        content.userInfo = info
        do {
            try await UNUserNotificationCenter.current().add(
                UNNotificationRequest(
                    identifier: ChatMessageNotification.resultIdentifier(for: pushId), content: content, trigger: nil))
        } catch {
            // Best-effort result banner.
        }
    }
}
