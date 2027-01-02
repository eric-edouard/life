import Foundation
import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import Observation
import UserNotifications

/// Manages hidden people, chats, and matters in Life: temporary reveal, cache suppression, background purge, and hide/show acts.
@MainActor @Observable
final class HiddenContentController {
    private static let hideExplainedKey = "life.hideInLife.explained"

    /// Temporary in-memory reveal of hidden items (Settings → Privacy → Hidden). Resets on background; never persists.
    var showsHiddenInLife = false {
        didSet {
            Thumbnails.suppressesCaching = isSuppressingDiskCache
            if showsHiddenInLife, let life { life.watch?.clearContent(now: life.now()) }
        }
    }
    /// Tracks hidden items opened outside temporary reveal so disk caching stays off and background purge always runs.
    @ObservationIgnored var session = HiddenContentSession() {
        didSet { Thumbnails.suppressesCaching = isSuppressingDiskCache }
    }
    /// Bumped whenever hidden state is purged or reset so stale in-flight reads never repopulate memory or disk.
    @ObservationIgnored var resetEpoch = 0

    @ObservationIgnored private weak var life: LifeStore?

    func bind(life: LifeStore) {
        self.life = life
    }

    /// People, chats, matters and affected matters currently hidden in Life (from the latest `read_settings`).
    var hiddenInLife: SettingsView.HiddenInLife {
        life?.settings.value?.hiddenInLife ?? .init()
    }

    /// Whether disk caches (pictures, thread, thumbnails) must stay off because temporary reveal or a hidden view is open.
    var isSuppressingDiskCache: Bool {
        session.suppressesDiskCache(isRevealing: showsHiddenInLife)
    }

    func resetForPairingChange() {
        showsHiddenInLife = false
        session.reset()
        resetEpoch &+= 1
    }

    func noteHiddenRead() {
        session.noteHiddenRead()
    }

    func isPersonHidden(_ ref: String) -> Bool {
        hiddenInLife.personRefs.contains(ref)
    }

    func isChatHidden(_ ref: ChatRef) -> Bool {
        hiddenInLife.chatRefs.contains(ref.description)
    }

    func isMatterHidden(_ id: String) -> Bool {
        hiddenInLife.matterIDs.contains(id)
    }

    /// Whether a card belongs to any currently hidden person, chat, matter, or person-linked matter (`affectedMatters`).
    func isCardHidden(_ card: RequestForOwner) -> Bool {
        hiddenInLife.hides(card: card)
    }

    /// Whether an incoming foreground notification belongs to a hidden subject. Never relaxed by temporary reveal.
    func isNotificationHidden(route: NotificationRoute?, userInfo: [AnyHashable: Any]) -> Bool {
        let hidden = hiddenInLife
        guard !hidden.isEmpty, let life else { return false }
        let snapshot = notificationLookupSnapshot(in: life)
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
    func hide(_ target: HiddenInLifeTarget) async -> Bool {
        guard let life else { return false }
        guard !life.isOutOfReach else {
            life.toasts.post(
                Toast(mark: .offline, title: "Couldn’t hide right now", detail: life.whyOutOfReach),
                about: .hiddenInLife, stay: .seconds(4))
            return false
        }
        // Snapshot pre-refresh cards & thread entries so delivered alerts (e.g. draft-ready pushes carrying only pushId)
        // can still be matched to the hidden subject after refreshSettings() updates hiddenInLife.
        let preHideSnapshot = notificationLookupSnapshot(in: life)
        do {
            _ = try await life.api.changeLocalChatState(ChatMarksChange(target.scope, hiddenInLife: true))
        } catch {
            life.toasts.post(
                Toast(mark: .alert, title: "Couldn’t hide in Life", detail: MCPError.of(error).reason),
                about: .hiddenInLife, stay: .seconds(4))
            return false
        }
        // Refresh settings BEFORE clearing delivered notifications so `hiddenInLife` includes fresh people/chats/
        // matters/affectedMatters; union `target` as fallback if the settings refresh fails transiently.
        await life.refreshSettings()
        let effectiveHidden = hiddenInLife.including(target)
        await life.messaging.codes.invalidate(effectiveHidden.chatRefs.union(effectiveHidden.personRefs))
        await Self.removeDeliveredNotificationsMatching(
            hidden: effectiveHidden,
            cardsByRef: preHideSnapshot.cardsByRef,
            cardsByPushId: preHideSnapshot.cardsByPushId,
            entriesById: preHideSnapshot.entriesById)
        // Purge lists/thread/notification/person disk caches & fence pre-hide in-flight reads without blanking an open
        // detail page; note hidden content so in-memory detail pages still purge on next background even after pop.
        session.noteHiddenRead()
        purgeMemoryAndDisk(clearDetailPages: false)
        await refreshAfterVisibilityChange(in: life, includeSettings: false)
        life.updateBadge()
        life.publishHomeCards()
        life.publishHomeWork()
        let firstTime = !UserDefaults.standard.bool(forKey: Self.hideExplainedKey)
        if firstTime { UserDefaults.standard.set(true, forKey: Self.hideExplainedKey) }
        let detail = firstTime ? "Out of lists, search, and alerts. Data stays." : nil
        life.toasts.post(
            Toast(
                mark: .hidden,
                title: "Hidden in Life",
                detail: detail,
                action: Toast.Action(label: "Undo") { [weak self] in
                    Task { _ = await self?.show(target, showToast: false) }
                },
                accessibilityID: "toast.hiddenInLife"),
            about: .hiddenInLife, stay: .seconds(6))
        return true
    }

    /// Restores visibility of a hidden person, chat, or Matter without touching independent marks or data.
    @discardableResult
    func show(_ target: HiddenInLifeTarget, showToast: Bool = true) async -> Bool {
        guard let life else { return false }
        guard !life.isOutOfReach else {
            life.toasts.post(
                Toast(mark: .offline, title: "Couldn’t show right now", detail: life.whyOutOfReach),
                about: .hiddenInLife, stay: .seconds(4))
            return false
        }
        do {
            _ = try await life.api.changeLocalChatState(ChatMarksChange(target.scope, hiddenInLife: false))
        } catch {
            life.toasts.post(
                Toast(mark: .alert, title: "Couldn’t show in Life", detail: MCPError.of(error).reason),
                about: .hiddenInLife, stay: .seconds(4))
            return false
        }
        await life.refreshSettings()
        await refreshAfterVisibilityChange(in: life, includeSettings: false)
        if showToast {
            life.toasts.post(
                Toast(mark: .tick, isDone: true, title: "Shown in Life", accessibilityID: "toast.shownInLife"),
                about: .hiddenInLife, stay: .seconds(3))
        }
        return true
    }

    /// Marks a hidden detail view opened from Settings → Privacy → Hidden so pictures/media never cache persistently.
    @discardableResult
    func beginView() -> UUID {
        session.beginView()
    }

    /// Closes a hidden detail view opened from Settings and immediately purges detail, media, and picture caches.
    func endView(_ id: UUID, door: OutsideThreadDoor) {
        guard session.endView(id), let life else { return }
        life.messaging.closePages(notIn: door.openChatTargets)
        purgeDetailAndMediaCaches()
    }

    /// Temporary "Show hidden" toggle inside Settings → Privacy → Hidden. Never persisted and never re-enables alerts,
    /// badges, widgets, or disk caching.
    func setShowsHidden(_ show: Bool) async {
        guard let life, showsHiddenInLife != show else { return }
        showsHiddenInLife = show
        if show {
            session.noteHiddenRead()
            // Ensure `hiddenInLife` (including `affectedMatters`) is fresh before revealed items/work update badge & widget.
            await life.refreshSettings()
            guard showsHiddenInLife else { return }
            await refreshAfterVisibilityChange(in: life, includeSettings: false)
        } else {
            purgeMemoryAndDisk(clearDetailPages: true)
            await refreshAfterVisibilityChange(in: life, includeSettings: true)
        }
    }

    /// Resets temporary reveal and dismisses hidden pages whenever the app backgrounds so hidden items never linger
    /// in navigation stacks, memory, `ThreadNotificationCache`, or disk caches, and stale responses cannot recache.
    func resetForBackground(door: OutsideThreadDoor) {
        guard let life else { return }
        life.messaging.codes.lock()
        let wasRevealed = showsHiddenInLife
        let canonical = life.settings.value?.hiddenInLife
        let hidden = canonical ?? .init()
        let (shouldInspect, hadHiddenContent, hadActiveView) = session.prepareBackgroundReset(
            isRevealing: wasRevealed, hasAnyHidden: !hidden.isEmpty)
        guard shouldInspect else { return }
        showsHiddenInLife = false
        let dismissedHidden = door.dismissHiddenPages { page in
            isPageHidden(
                page, canonical: canonical, wasTemporaryReveal: wasRevealed || hadActiveView)
        }
        life.messaging.closePages(notIn: door.openChatTargets)
        guard
            session.finishBackgroundPurge(
                wasRevealed: wasRevealed, dismissedHidden: dismissedHidden, hadHiddenContent: hadHiddenContent)
        else { return }
        purgeMemoryAndDisk(clearDetailPages: true)
    }

    /// Purges detail pages, closed chat pages, chat media, voice clips, and picture caches immediately after closing a
    /// hidden item from Settings without blanking non-hidden foreground lists or thread history.
    func purgeDetailAndMediaCaches() {
        guard let life else { return }
        resetEpoch &+= 1
        life.messaging.purgeHiddenCaches(closeOpenPages: false, includeLists: false)
        life.personStore.startOver()
        life.personReachStore.startOver()
        life.personCache?.clear()
        life.mattersStore.startOver()
        life.projectsStore.startOver()
        life.linksStore.startOver()
        life.cards.trimMatterChecks(to: [])
        life.parties.clearMemory(removingPictureIDs: hiddenInLife.pictureIDs)
        ClipAudio.clear()
    }

    /// Clears revealed/hidden in-memory stores, `ThreadNotificationCache`, `lifelog/life-thread`, and `lifelog/chat-list`
    /// on disk, and fences all in-flight reads so stale responses can never repopulate memory or disk.
    func purgeMemoryAndDisk(clearDetailPages: Bool) {
        guard let life else { return }
        resetEpoch &+= 1
        life.searchHistory.forgetAll()
        life.messaging.purgeHiddenCaches(closeOpenPages: false, includeLists: true)
        life.peopleStore.startOver()
        life.personReachStore.startOver()
        life.personCache?.clear()
        life.agentWorkStore.startOver()
        life.cards.clearRevealedReads()
        life.thread.clearRevealedHistory()
        ThreadNotificationCache.clearExchanges(in: AppGroup.defaults)
        if clearDetailPages {
            life.personStore.startOver()
            life.mattersStore.startOver()
            life.projectsStore.startOver()
            life.linksStore.startOver()
            life.parties.clearMemory(removingPictureIDs: hiddenInLife.pictureIDs)
            ClipAudio.clear()
        }
    }

    /// Whether a pushed page or modal displays a hidden subject or the Hidden settings screen.
    func isPageHidden(
        _ page: OutsideThread, canonical: SettingsView.HiddenInLife?, wasTemporaryReveal: Bool
    ) -> Bool {
        guard let life else { return false }
        let hidden = canonical ?? .init()
        switch page {
        case .settings(.page(.privacy(.hidden))), .settings(.root(.setting("privacy/hidden"))):
            return true
        case .profile(let presentation):
            return hidden.personRefs.contains(presentation.ref)
                || (presentation.chat.map { isChatTargetHidden($0, canonical: canonical, in: life) } ?? false)
        case .matter(let presentation), .matterHistory(let presentation):
            return hidden.hides(matterID: presentation.matterId)
        case .messaging(.chatPage(let presentation)):
            return isChatTargetHidden(presentation.target, canonical: canonical, in: life)
        case .messaging(.chatInfo(let target)):
            return isChatTargetHidden(target, canonical: canonical, in: life)
        case .ask(let presentation):
            return isAskPageHidden(presentation, hidden: hidden, in: life)
        case .messaging(.draftLanding(let landing)):
            switch landing.subject {
            case .draft(let pushId, _):
                if let card = life.cards.read.value?.cards.first(where: { $0.requestForOwner?.pushId == pushId })?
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
                        || (life.cards.askOnAMatter(cardRef)?.requestForOwner.map(hidden.hides(card:)) == true)
                case .chat:
                    return wasTemporaryReveal
                case .ask, .pluginChat:
                    return false
                }
            }
        case .messaging(.forward(let presentation)):
            return isChatTargetHidden(.chat(presentation.message.chat), canonical: canonical, in: life)
                || wasTemporaryReveal
        // A project read while hidden things show lists its hidden matters too.
        case .messaging(.messageVersions), .project:
            return wasTemporaryReveal
        default:
            return false
        }
    }

    private func isAskPageHidden(
        _ presentation: AskPresentation, hidden: SettingsView.HiddenInLife, in life: LifeStore
    ) -> Bool {
        switch presentation.kind {
        case .ref(let ref, _, _), .evidence(let ref, _, _):
            if hidden.hides(ref: ref) { return true }
            if let card = life.cards.askOnAMatter(ref)?.requestForOwner, hidden.hides(card: card) { return true }
        case .notification(let pushId, let kept, let origin, let client):
            if let card = life.cards.askNamed(
                pushId: pushId, kept: kept, origin: origin, client: client, pairedWith: life.pairedTarget
            )?.requestForOwner, hidden.hides(card: card) {
                return true
            }
        case .people(let refs):
            if refs.contains(where: { ref in
                hidden.hides(ref: ref)
                    || (life.cards.askOnAMatter(ref)?.requestForOwner.map(hidden.hides(card:)) == true)
            }) {
                return true
            }
        case .voices(let selected):
            if let selected, let card = life.cards.askOnAMatter(selected)?.requestForOwner, hidden.hides(card: card) {
                return true
            }
        }
        if let openRef = life.cards.openedAsk(for: presentation.id) {
            if hidden.hides(ref: openRef) { return true }
            if let card = life.cards.askOnAMatter(openRef)?.requestForOwner, hidden.hides(card: card) { return true }
        }
        return false
    }

    private func isChatTargetHidden(
        _ target: ChatPageTarget, canonical: SettingsView.HiddenInLife?, in life: LifeStore
    ) -> Bool {
        let loadedChat = life.messaging.pageIfLoaded(target)?.read.value?.chat
        return SettingsView.HiddenInLife.isChatTargetHidden(
            canonical,
            target: target,
            loadedChat: loadedChat,
            heldRowPerson: life.messaging.heldRow(target)?.person)
    }

    private func refreshAfterVisibilityChange(in life: LifeStore, includeSettings: Bool = true) async {
        if includeSettings {
            await life.refreshSettings()
        }
        async let itemsTask: Void = life.refreshItems()
        async let listTask: Void = life.messaging.list.refresh(isWhole: true, isAfterChange: true)
        async let archivedTask: Void = life.messaging.archived.refresh(isWhole: true, isAfterChange: true)
        async let peopleTask: Void = life.refreshPeople()
        async let workTask: Void = life.refreshAgentWork()
        _ = await (itemsTask, listTask, archivedTask, peopleTask, workTask)
    }

    private func notificationLookupSnapshot(in life: LifeStore) -> (
        cardsByRef: [String: RequestForOwner],
        cardsByPushId: [String: RequestForOwner],
        entriesById: [Int: SettingsView.HiddenInLife.EntryLink]
    ) {
        var cardsByRef: [String: RequestForOwner] = [:]
        var cardsByPushId: [String: RequestForOwner] = [:]
        for item in life.cards.read.value?.cards ?? [] {
            guard let card = life.cards.ask(item.ref)?.requestForOwner ?? item.requestForOwner else { continue }
            cardsByRef[card.ref] = card
            if let pushId = card.pushId { cardsByPushId[pushId] = card }
        }
        var entriesById: [Int: SettingsView.HiddenInLife.EntryLink] = [:]
        for entry in life.thread.entries {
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
