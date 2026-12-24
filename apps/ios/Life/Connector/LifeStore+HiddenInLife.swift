import Foundation
import LifeMessaging
import LifeReadState
import LifeUI
import LifeWire
import UserNotifications

/// A resolved person, single chat, or Matter that can be hidden or shown again in Life (V10).
enum HiddenInLifeTarget: Hashable, Sendable {
    case person(ref: String, name: String)
    case chat(ref: ChatRef, name: String)
    case matter(id: String, name: String)

    var scope: ChatMarksChange.Scope {
        switch self {
        case .person(let ref, _): .person(ref)
        case .chat(let ref, _): .chats([ChatMarksChange.Chat(ref)])
        case .matter(let id, _): .matter(id)
        }
    }

    var name: String {
        switch self {
        case .person(_, let name), .chat(_, let name), .matter(_, let name): name
        }
    }
}

extension LifeStore {
    private static let hideExplainedKey = "life.hideInLife.explained"

    /// People, chats and matters currently hidden in Life (from the latest `read_settings`).
    var hiddenInLife: SettingsView.HiddenInLife {
        settings.value?.hiddenInLife ?? .init()
    }

    func isPersonHiddenInLife(_ ref: String) -> Bool {
        hiddenInLife.personRefs.contains(ref)
    }

    func isChatHiddenInLife(_ ref: ChatRef) -> Bool {
        hiddenInLife.chatRefs.contains(ref.description)
    }

    func isMatterHiddenInLife(_ id: String) -> Bool {
        hiddenInLife.matterIDs.contains(id)
    }

    /// Whether a card belongs to any currently hidden person, chat or matter (independent of temporary reveal).
    func isCardHiddenInLife(_ card: RequestForOwner) -> Bool {
        let hidden = hiddenInLife
        guard !hidden.isEmpty else { return false }
        if let matterID = card.matter?.id, hidden.matterIDs.contains(matterID) { return true }
        if let partyRef = card.matter?.onlyParty?.ref, hidden.personRefs.contains(partyRef) { return true }
        if (card.onMatters ?? []).contains(where: { hidden.matterIDs.contains($0.id) }) { return true }
        if let partyRef = card.networkIdentity?.party?.ref, hidden.personRefs.contains(partyRef) { return true }
        if let mailRef = card.mailParty?.ref, hidden.personRefs.contains(mailRef) { return true }
        if let chatRef = card.chatPage?.chatRef?.description, hidden.chatRefs.contains(chatRef) { return true }
        if let personRef = card.chatPage?.person, hidden.personRefs.contains(personRef) { return true }
        if let subject = card.subject {
            if hidden.personRefs.contains(subject) || hidden.matterIDs.contains(subject)
                || hidden.chatRefs.contains(subject)
            {
                return true
            }
        }
        return false
    }

    /// Whether an incoming foreground notification belongs to a hidden subject. Never relaxed by temporary reveal.
    func isNotificationHidden(route: NotificationRoute?, userInfo: [AnyHashable: Any]) -> Bool {
        let hidden = hiddenInLife
        guard !hidden.isEmpty else { return false }
        if let card = OwnerRequestNotification.card(in: userInfo), isCardHiddenInLife(card) {
            return true
        }
        if case .requestForOwner(let pushId, _, _, _, _)? = route {
            let ref = OwnerRequestNotification.shownRef(in: userInfo)
            if let existing = ref.flatMap({ cards.ask($0)?.requestForOwner })
                ?? cards.read.value?.cards.first(where: { $0.requestForOwner?.pushId == pushId })?.requestForOwner,
                isCardHiddenInLife(existing)
            {
                return true
            }
            if let chat = userInfo["chat"] as? String, hidden.chatRefs.contains(chat) {
                return true
            }
        }
        if case .thread(let pushId, _, _, _)? = route, let pushId,
            let entryId = userInfo[ThreadNotification.entryIdKey] as? Int,
            let entry = thread.entries.first(where: { $0.id == entryId })
        {
            if entry.handed.contains(where: { $0.matter.map(hidden.matterIDs.contains) == true }) {
                return true
            }
            _ = pushId
        }
        return false
    }

    /// Hides a resolved person, single chat, or Matter in Life with immediate cache cleanup and an Undo toast.
    @discardableResult
    func hideInLife(_ target: HiddenInLifeTarget) async -> Bool {
        guard !isOutOfReach else {
            toasts.post(
                Toast(mark: .offline, title: "Couldn’t hide right now", detail: whyOutOfReach),
                about: .hiddenInLife, stay: .seconds(4))
            return false
        }
        do {
            _ = try await api.changeLocalChatState(ChatMarksChange(target.scope, hiddenInLife: true))
        } catch {
            toasts.post(
                Toast(mark: .alert, title: "Couldn’t hide in Life", detail: MCPError.of(error).reason),
                about: .hiddenInLife, stay: .seconds(4))
            return false
        }
        messaging.purgeHiddenCaches()
        await removeDeliveredNotificationsMatchingHidden()
        await refreshAfterVisibilityChange()
        let firstTime = !UserDefaults.standard.bool(forKey: Self.hideExplainedKey)
        if firstTime { UserDefaults.standard.set(true, forKey: Self.hideExplainedKey) }
        let detail = firstTime ? "Out of lists, search, and alerts. Data stays." : nil
        toasts.post(
            Toast(
                mark: .hidden,
                title: "Hidden in Life",
                detail: detail,
                action: Toast.Action(label: "Undo") { [weak self] in
                    Task { _ = await self?.showInLife(target, showToast: false) }
                },
                accessibilityID: "toast.hiddenInLife"),
            about: .hiddenInLife, stay: .seconds(6))
        return true
    }

    /// Restores visibility of a hidden person, chat, or Matter without touching independent marks or data.
    @discardableResult
    func showInLife(_ target: HiddenInLifeTarget, showToast: Bool = true) async -> Bool {
        guard !isOutOfReach else {
            toasts.post(
                Toast(mark: .offline, title: "Couldn’t show right now", detail: whyOutOfReach),
                about: .hiddenInLife, stay: .seconds(4))
            return false
        }
        do {
            _ = try await api.changeLocalChatState(ChatMarksChange(target.scope, hiddenInLife: false))
        } catch {
            toasts.post(
                Toast(mark: .alert, title: "Couldn’t show in Life", detail: MCPError.of(error).reason),
                about: .hiddenInLife, stay: .seconds(4))
            return false
        }
        await refreshAfterVisibilityChange()
        if showToast {
            toasts.post(
                Toast(mark: .tick, isDone: true, title: "Shown in Life", accessibilityID: "toast.shownInLife"),
                about: .hiddenInLife, stay: .seconds(3))
        }
        return true
    }

    /// Temporary "Show hidden" toggle inside Settings → Privacy → Hidden. Never persisted and never re-enables alerts.
    func setShowsHiddenInLife(_ show: Bool) async {
        guard showsHiddenInLife != show else { return }
        showsHiddenInLife = show
        if !show {
            messaging.purgeHiddenCaches()
        }
        await refreshAfterVisibilityChange()
    }

    /// Resets temporary reveal whenever the app backgrounds or switches pairings so hidden items never linger.
    func endTemporaryRevealIfNeeded() {
        guard showsHiddenInLife else { return }
        showsHiddenInLife = false
        messaging.purgeHiddenCaches()
        Task { await refreshAfterVisibilityChange() }
    }

    private func refreshAfterVisibilityChange() async {
        async let settingsTask: Void = refreshSettings()
        async let itemsTask: Void = refreshItems()
        async let listTask: Void = messaging.list.refresh(isWhole: true, isAfterChange: true)
        async let archivedTask: Void = messaging.archived.refresh(isWhole: true, isAfterChange: true)
        async let peopleTask: Void = refreshPeople()
        async let workTask: Void = refreshAgentWork()
        _ = await (settingsTask, itemsTask, listTask, archivedTask, peopleTask, workTask)
    }

    private func removeDeliveredNotificationsMatchingHidden() async {
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications()
        let toRemove = delivered.compactMap { notification -> String? in
            let info = notification.request.content.userInfo
            let route = NotificationRoute(userInfo: info, title: notification.request.content.title)
            return isNotificationHidden(route: route, userInfo: info) ? notification.request.identifier : nil
        }
        if !toRemove.isEmpty {
            center.removeDeliveredNotifications(withIdentifiers: toRemove)
        }
    }
}
