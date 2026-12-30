import Foundation
import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import UserNotifications

extension LifeStore {
    private static let hideExplainedKey = "life.hideInLife.explained"

    /// People, chats, matters and affected matters currently hidden in Life (from the latest `read_settings`).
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

    /// Whether a card belongs to any currently hidden person, chat, matter, or person-linked matter (`affectedMatters`).
    func isCardHiddenInLife(_ card: RequestForOwner) -> Bool {
        hiddenInLife.hides(card: card)
    }

    /// Whether an incoming foreground notification belongs to a hidden subject. Never relaxed by temporary reveal.
    func isNotificationHidden(route: NotificationRoute?, userInfo: [AnyHashable: Any]) -> Bool {
        let hidden = hiddenInLife
        guard !hidden.isEmpty else { return false }
        let snapshot = notificationLookupSnapshot()
        return hidden.hidesNotification(
            route: route,
            userInfo: userInfo,
            cardsByRef: snapshot.cardsByRef,
            cardsByPushId: snapshot.cardsByPushId,
            entriesById: snapshot.entriesById)
    }

    /// Hides a resolved person, single chat, or Matter in Life with fresh settings, reliable alert cleanup, cache purge,
    /// and an Undo toast.
    @discardableResult
    func hideInLife(_ target: HiddenInLifeTarget) async -> Bool {
        guard !isOutOfReach else {
            toasts.post(
                Toast(mark: .offline, title: "Couldn’t hide right now", detail: whyOutOfReach),
                about: .hiddenInLife, stay: .seconds(4))
            return false
        }
        // Snapshot pre-refresh cards & thread entries so delivered alerts (e.g. draft-ready pushes carrying only pushId)
        // can still be matched to the hidden subject after refreshSettings() updates hiddenInLife.
        let preHideSnapshot = notificationLookupSnapshot()
        do {
            _ = try await api.changeLocalChatState(ChatMarksChange(target.scope, hiddenInLife: true))
        } catch {
            toasts.post(
                Toast(mark: .alert, title: "Couldn’t hide in Life", detail: MCPError.of(error).reason),
                about: .hiddenInLife, stay: .seconds(4))
            return false
        }
        // Refresh settings BEFORE clearing delivered notifications so `hiddenInLife` includes fresh people/chats/
        // matters/affectedMatters; union `target` as fallback if the settings refresh fails transiently.
        await refreshSettings()
        let effectiveHidden = hiddenInLife.including(target)
        await messaging.codes.invalidate(effectiveHidden.chatRefs.union(effectiveHidden.personRefs))
        await Self.removeDeliveredNotificationsMatching(
            hidden: effectiveHidden,
            cardsByRef: preHideSnapshot.cardsByRef,
            cardsByPushId: preHideSnapshot.cardsByPushId,
            entriesById: preHideSnapshot.entriesById)
        // Purge lists/thread/notification/person disk caches & fence pre-hide in-flight reads without blanking an open
        // detail page; note hidden content so in-memory detail pages still purge on next background even after pop.
        hiddenContent.noteHiddenRead()
        purgeHiddenMemoryAndDisk(clearDetailPages: false)
        await refreshAfterVisibilityChange(includeSettings: false)
        updateBadge()
        publishHomeCards()
        publishHomeWork()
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
        await refreshSettings()
        await refreshAfterVisibilityChange(includeSettings: false)
        if showToast {
            toasts.post(
                Toast(mark: .tick, isDone: true, title: "Shown in Life", accessibilityID: "toast.shownInLife"),
                about: .hiddenInLife, stay: .seconds(3))
        }
        return true
    }

    /// Whether disk caches (pictures, thread, thumbnails) must stay off because temporary reveal or a hidden view is open.
    var isSuppressingHiddenDiskCache: Bool {
        hiddenContent.suppressesDiskCache(isRevealing: showsHiddenInLife)
    }

    /// Marks a hidden detail view opened from Settings → Privacy → Hidden so pictures/media never cache persistently.
    @discardableResult
    func beginHiddenView() -> UUID {
        hiddenContent.beginView()
    }

    /// Closes a hidden detail view opened from Settings and immediately purges detail, media, and picture caches.
    func endHiddenView(_ id: UUID, door: OutsideThreadDoor) {
        guard hiddenContent.endView(id) else { return }
        messaging.closePages(notIn: door.openChatTargets)
        purgeHiddenDetailAndMediaCaches()
    }

    /// Temporary "Show hidden" toggle inside Settings → Privacy → Hidden. Never persisted and never re-enables alerts,
    /// badges, widgets, or disk caching.
    func setShowsHiddenInLife(_ show: Bool) async {
        guard showsHiddenInLife != show else { return }
        showsHiddenInLife = show
        if show {
            hiddenContent.noteHiddenRead()
            // Ensure `hiddenInLife` (including `affectedMatters`) is fresh before revealed items/work update badge & widget.
            await refreshSettings()
            guard showsHiddenInLife else { return }
            await refreshAfterVisibilityChange(includeSettings: false)
        } else {
            purgeHiddenMemoryAndDisk(clearDetailPages: true)
            await refreshAfterVisibilityChange(includeSettings: true)
        }
    }

    /// Resets temporary reveal and dismisses hidden pages whenever the app backgrounds so hidden items never linger
    /// in navigation stacks, memory, `ThreadNotificationCache`, or disk caches, and stale responses cannot recache.
    func resetHiddenStateForBackground(door: OutsideThreadDoor) {
        messaging.codes.lock()
        let wasRevealed = showsHiddenInLife
        let canonical = settings.value?.hiddenInLife
        let hidden = canonical ?? .init()
        let (shouldInspect, hadHiddenContent, hadActiveView) = hiddenContent.prepareBackgroundReset(
            isRevealing: wasRevealed, hasAnyHidden: !hidden.isEmpty)
        guard shouldInspect else { return }
        showsHiddenInLife = false
        let dismissedHidden = door.dismissHiddenPages { page in
            isPageHiddenInLife(
                page, canonical: canonical, wasTemporaryReveal: wasRevealed || hadActiveView)
        }
        messaging.closePages(notIn: door.openChatTargets)
        guard
            hiddenContent.finishBackgroundPurge(
                wasRevealed: wasRevealed, dismissedHidden: dismissedHidden, hadHiddenContent: hadHiddenContent)
        else { return }
        purgeHiddenMemoryAndDisk(clearDetailPages: true)
    }

    /// Purges detail pages, closed chat pages, chat media, voice clips, and picture caches immediately after closing a
    /// hidden item from Settings without blanking non-hidden foreground lists or thread history.
    func purgeHiddenDetailAndMediaCaches() {
        hiddenResetEpoch &+= 1
        messaging.purgeHiddenCaches(closeOpenPages: false, includeLists: false)
        personStore.startOver()
        personReachStore.startOver()
        personCache?.clear()
        mattersStore.startOver()
        projectsStore.startOver()
        linksStore.startOver()
        cards.trimMatterChecks(to: [])
        parties.clearMemory(removingPictureIDs: hiddenInLife.pictureIDs)
        ClipAudio.clear()
    }

    /// Clears revealed/hidden in-memory stores, `ThreadNotificationCache`, `lifelog/life-thread`, and `lifelog/chat-list`
    /// on disk, and fences all in-flight reads so stale responses can never repopulate memory or disk.
    func purgeHiddenMemoryAndDisk(clearDetailPages: Bool) {
        hiddenResetEpoch &+= 1
        forgetSearch()
        messaging.purgeHiddenCaches(closeOpenPages: false, includeLists: true)
        peopleStore.startOver()
        personReachStore.startOver()
        personCache?.clear()
        agentWorkStore.startOver()
        cards.clearRevealedReads()
        thread.clearRevealedHistory()
        ThreadNotificationCache.clearExchanges(in: AppGroup.defaults)
        if clearDetailPages {
            personStore.startOver()
            mattersStore.startOver()
            projectsStore.startOver()
            linksStore.startOver()
            parties.clearMemory(removingPictureIDs: hiddenInLife.pictureIDs)
            ClipAudio.clear()
        }
    }

    /// Whether a pushed page or modal displays a hidden subject or the Hidden settings screen.
    func isPageHiddenInLife(
        _ page: OutsideThread, canonical: SettingsView.HiddenInLife?, wasTemporaryReveal: Bool
    ) -> Bool {
        let hidden = canonical ?? .init()
        switch page {
        case .settingsPage(.privacy(.hidden)), .settings(.setting("privacy/hidden")):
            return true
        case .profile(let presentation):
            return hidden.personRefs.contains(presentation.ref)
                || (presentation.chat.map { isChatTargetHiddenInLife($0, canonical: canonical) } ?? false)
        case .matter(let presentation), .matterHistory(let presentation):
            return hidden.hides(matterID: presentation.matterId)
        case .chatPage(let presentation):
            return isChatTargetHiddenInLife(presentation.target, canonical: canonical)
        case .chatInfo(let target):
            return isChatTargetHiddenInLife(target, canonical: canonical)
        case .ask(let presentation):
            return isAskPageHiddenInLife(presentation, hidden: hidden)
        case .draftLanding(let landing):
            switch landing.subject {
            case .draft(let pushId, _):
                if let card = cards.read.value?.cards.first(where: { $0.requestForOwner?.pushId == pushId })?
                    .requestForOwner
                {
                    return hidden.hides(card: card)
                }
                return wasTemporaryReveal
            case .message:
                return wasTemporaryReveal
            }
        case .file(let presentation):
            return presentation.items.contains { item in
                switch item.source {
                case .card(let cardRef, _), .requestFile(card: let cardRef, _),
                    .reviewFile(card: let cardRef, _, _):
                    return hidden.hides(ref: cardRef)
                        || (cards.askOnAMatter(cardRef)?.requestForOwner.map(hidden.hides(card:)) == true)
                case .chat:
                    return wasTemporaryReveal
                case .ask, .pluginChat:
                    return false
                }
            }
        case .forward(let presentation):
            return isChatTargetHiddenInLife(.chat(presentation.message.chat), canonical: canonical)
                || wasTemporaryReveal
        // A project read while hidden things show lists its hidden matters too.
        case .messageVersions, .project:
            return wasTemporaryReveal
        default:
            return false
        }
    }

    private func isAskPageHiddenInLife(
        _ presentation: AskPresentation, hidden: SettingsView.HiddenInLife
    ) -> Bool {
        switch presentation.kind {
        case .ref(let ref, _, _), .evidence(let ref, _, _):
            if hidden.hides(ref: ref) { return true }
            if let card = cards.askOnAMatter(ref)?.requestForOwner, hidden.hides(card: card) { return true }
        case .notification(let pushId, let kept, let origin, let client):
            if let card = cards.askNamed(
                pushId: pushId, kept: kept, origin: origin, client: client, pairedWith: pairedTarget
            )?.requestForOwner, hidden.hides(card: card) {
                return true
            }
        case .people(let refs):
            if refs.contains(where: { ref in
                hidden.hides(ref: ref)
                    || (cards.askOnAMatter(ref)?.requestForOwner.map(hidden.hides(card:)) == true)
            }) {
                return true
            }
        case .voices(let selected):
            if let selected, let card = cards.askOnAMatter(selected)?.requestForOwner, hidden.hides(card: card) {
                return true
            }
        }
        if let openRef = cards.openedAsk(for: presentation.id) {
            if hidden.hides(ref: openRef) { return true }
            if let card = cards.askOnAMatter(openRef)?.requestForOwner, hidden.hides(card: card) { return true }
        }
        return false
    }

    private func isChatTargetHiddenInLife(_ target: ChatPageTarget, canonical: SettingsView.HiddenInLife?) -> Bool {
        let loadedChat = messaging.pageIfLoaded(target)?.read.value?.chat
        return SettingsView.HiddenInLife.isChatTargetHidden(
            canonical,
            target: target,
            loadedChat: loadedChat,
            heldRowPerson: messaging.heldRow(target)?.person)
    }

    private func refreshAfterVisibilityChange(includeSettings: Bool = true) async {
        if includeSettings {
            await refreshSettings()
        }
        async let itemsTask: Void = refreshItems()
        async let listTask: Void = messaging.list.refresh(isWhole: true, isAfterChange: true)
        async let archivedTask: Void = messaging.archived.refresh(isWhole: true, isAfterChange: true)
        async let peopleTask: Void = refreshPeople()
        async let workTask: Void = refreshAgentWork()
        _ = await (itemsTask, listTask, archivedTask, peopleTask, workTask)
    }

    private func notificationLookupSnapshot() -> (
        cardsByRef: [String: RequestForOwner],
        cardsByPushId: [String: RequestForOwner],
        entriesById: [Int: SettingsView.HiddenInLife.EntryLink]
    ) {
        var cardsByRef: [String: RequestForOwner] = [:]
        var cardsByPushId: [String: RequestForOwner] = [:]
        for item in cards.read.value?.cards ?? [] {
            guard let card = cards.ask(item.ref)?.requestForOwner ?? item.requestForOwner else { continue }
            cardsByRef[card.ref] = card
            if let pushId = card.pushId { cardsByPushId[pushId] = card }
        }
        var entriesById: [Int: SettingsView.HiddenInLife.EntryLink] = [:]
        for entry in thread.entries {
            guard let id = entry.entry else { continue }
            entriesById[id] = SettingsView.HiddenInLife.EntryLink(
                matter: entry.matter,
                handedMatters: entry.handed?.compactMap(\.matter) ?? [],
                refs: entry.refs)
        }
        return (cardsByRef, cardsByPushId, entriesById)
    }

    /// Runs delivered-notification lookup & removal off the main actor using an immutable snapshot of hidden subjects.
    @concurrent nonisolated private static func removeDeliveredNotificationsMatching(
        hidden: SettingsView.HiddenInLife,
        cardsByRef: [String: RequestForOwner],
        cardsByPushId: [String: RequestForOwner],
        entriesById: [Int: SettingsView.HiddenInLife.EntryLink]
    ) async {
        #if DEBUG
            if E2E.isOn { return }
        #endif
        guard !hidden.isEmpty else { return }
        let center = UNUserNotificationCenter.current()
        let delivered = await center.deliveredNotifications()
        let toRemove = delivered.compactMap { notification -> String? in
            let info = notification.request.content.userInfo
            let route = NotificationRoute(userInfo: info, title: notification.request.content.title)
            return hidden.hidesNotification(
                route: route,
                userInfo: info,
                cardsByRef: cardsByRef,
                cardsByPushId: cardsByPushId,
                entriesById: entriesById)
                ? notification.request.identifier : nil
        }
        if !toRemove.isEmpty {
            center.removeDeliveredNotifications(withIdentifiers: toRemove)
        }
    }
}
