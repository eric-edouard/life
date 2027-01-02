import FieldDictation
import Glance
import LifeMessaging
import LifeReadState
import LifeNavigation
import LifeThreadState
import LifeTransport
import LifeWire
import LifeUI
import Library
import OwnerSettings
import ServerAPI
import Sharing
import SwiftUI
import UIKit

extension RootView {
    func configureOnAppear(state: RootViewState) {
        let door = state.door
        let dictations = state.dictations
        life.readScreenInFront = { [door, cards] in door.screenInFront(cards: cards) }
        life.askForUnlockPassword = { [door, unlock = life.unlock] in
            guard !unlock.isAwaitingPassword else { return false }
            unlock.isAwaitingPassword = true
            // However the sheet goes, the door says so, once.
            await withCheckedContinuation { gone in
                door.open(.computer(.unlock), zoom: .system) { gone.resume() }
            }
            unlock.isAwaitingPassword = false
            return unlock.hasPassword
        }
        thread.onLiveVoiceAct = { startLiveVoice(askedIn: $0) }
        // The phone he is looking at hears better than the pendant. Never the Mac app, which would answer too.
        if PhoneServices.takesSpokenLiveVoice {
            thread.onSpokenLiveVoiceAsk = { startLiveVoice(askedIn: $0) }
        }
        let destination: @MainActor () -> String? = { [door, cards, matters, person, life] in
            if let edit = Self.activeDraftEdit(door: door, cards: cards, matters: matters, life: life) {
                return "composer:draft:\(edit.composerKey)"
            }
            return ComposerOwner.current(door: door, cards: cards, matters: matters, people: person)
                .recoveryTargetKey
        }
        dictations.page.dictation.liveDestination = destination
        dictations.thread.dictation.liveDestination = { [dictations] in
            dictations.isThreadKept ? ComposerOwner.thread.recoveryTargetKey : destination()
        }
        capture.notifier.foregroundPairing = { [cards] in cards.pairing }
        capture.notifier.isHiddenSubject = { [hidden] route, info in
            hidden.isNotificationHidden(route: route, userInfo: info)
        }
        capture.notifier.refreshCardInFront = { [life, messaging, door, cards] pushId, ref, userInfo in
            async let asks: Void = life.refreshItems()
            async let badge: Void = messaging.cardPushed()
            if let front = door.chatInFront {
                async let chat: Void = messaging.refreshOpenChat(front)
                _ = await (asks, badge, chat)
            } else {
                _ = await (asks, badge)
            }
            var isChatVisible = false
            if let front = door.chatInFront {
                let page = messaging.page(front)
                // Open around an older message, the page doesn't show the draft.
                if !page.hasLater {
                    let targetChat: ChatPageTarget? =
                        OwnerRequestNotification.card(in: userInfo)?.chatPage
                        ?? ref.flatMap { cards.ask($0)?.requestForOwner?.chatPage }
                        ?? cards.read.value?.cards.first(where: { $0.requestForOwner?.pushId == pushId })?
                        .requestForOwner?.chatPage
                    if let targetChat, front == targetChat || page.merges(targetChat) {
                        isChatVisible = true
                    } else if let ref, page.draftCard(ref) != nil {
                        isChatVisible = true
                    }
                }
            }
            let isCardVisible: Bool =
                if let ask = door.askInFront {
                    switch ask.kind {
                    case .notification(let shownPushId, _, _, _): shownPushId == pushId
                    case .ref(let shownRef, _, _): ref != nil && shownRef == ref
                    default: false
                    }
                } else { false }
            return (isChatVisible, isCardVisible)
        }
        capture.notifier.foregroundVisibility = { [door, toasts] in
            (
                isPendantVisible: door.isPendantInFront,
                isHostUpdatesVisible: door.isHostUpdatesInFront,
                isSpokenListeningToastShown: toasts.stack.holds(.spokenListening)
            )
        }
        wireForegroundNotifier(state: state)
    }

    func applyRootLifecycle<Content: View>(_ content: Content, state: RootViewState) -> some View {
        content
            // Suppress thread/Hey Life notification banners & post-send continuations while on the main Life thread.
            .onChange(of: visibility.isOnMainThread(isTopLayer: state.door.isRootVisible(.life)), initial: true) {
                _, onThread in
                capture.notifier.isOnMainThread = onThread
                thread.isOnMainThread = onThread
            }
            .task(id: state.door.isRequestInFront && scenePhase != .background) { await noteLooking(state: state) }
            // His "Hey Life" ask as soon as Life hears it, then its steps, whatever became of its bubble.
            .task(id: visibility.isOnScreen && life.isPaired) {
                guard visibility.isOnScreen, life.isPaired else { return }
                await liveVoice.refresh()
            }
            .task(id: visibility.isOnScreen && life.isPaired) {
                guard visibility.isOnScreen, life.isPaired else { return }
                await life.followThread()
            }
            // What his workers are doing, for the session pill: read while the app is on screen.
            .task(id: visibility.isOnScreen && life.isPaired) {
                guard visibility.isOnScreen, life.isPaired else { return }
                await life.followAgentWork()
            }
            // Another pairing (even at the same URL): unsent words, attachments, open overlays, and confirmations belong to
            // the last one.
            .onChange(of: cards.pairing) {
                toasts.clearNotifications()
                state.text = ""
                isAsking = false
                state.attachments = []
                state.dictations.pairingChanged()
                dismissKeyboard()
                state.door.closeAll(animated: false)
            }
            // The field's words go with the page they were for (`AskField`), and so does the answer they reply to.
            .onChange(of: state.door.topField == nil) { (thread.replyTarget, thread.changedReminder) = (nil, nil) }
            .onChange(of: changedReminder(state: state)) { _, changed in
                if changed != nil {
                    isAsking = true
                } else if state.door.topField == nil, state.text.isEmpty, thread.replyTarget == nil {
                    isAsking = false
                }
            }
            // The keyboard put away with nothing written leaves the change.
            .onChange(of: isAsking) {
                if !isAsking, state.text.isEmpty { Motion.animate { thread.changedReminder = nil } }
            }
            .onChange(of: capture.routeToOpen, initial: true) {
                guard let route = capture.routeToOpen else { return }
                capture.routeToOpen = nil
                handleNotificationRoute(route, state: state)
            }
            .onChange(of: scenePhase == .active && life.hasPath, initial: true) { _, available in
                thread.canReconnect = available
            }
            .onChange(of: life.hasPath) {
                life.noteReach()
                if life.hasPath, scenePhase == .active { reconnected(state: state) }
                if life.hasPath, visibility.isOnScreen, life.isOutOfReach { refreshItems() }
            }
            .onChange(of: life.isOutOfReach) {
                guard !life.isOutOfReach else { return }
                reconnected(state: state)
                // The thread's first read failed meanwhile and nothing else repeats it.
                if cards.read.value == nil { refreshItems() }
            }
            .onChange(of: life.isOutOfReach, initial: true) { life.noteReach() }
            // `life://pair?...` opens Pair inside Settings when already paired, else first-run onboarding;
            // `life://open?ref=...` or `life://open?screen=...` replaces any open modal/overlay directly with zero flash.
            .onOpenURL { openAppURL($0) }
            .onLoginTransfer { state.door.openLoginImport(.transfer($0)) }
            #if DEBUG
                .onChange(of: scenePhase == .active, initial: true) { _, isActive in
                    if isActive, let link = E2E.takeOpenURL() { openAppURL(link) }
                }
            #endif
            // A `life:` link in Life's words (`life-open:`, made by `[Inline].styled`) or an in-app `life://` URL opens here.
            .environment(
                \.openURL,
                state.links.openURL { url in
                    if url.scheme == "life" {
                        openAppURL(url, isInApp: true)
                        return .handled
                    }
                    if let address = MapsApp.address(in: url) {
                        openInMaps(address, state: state)
                        return .handled
                    }
                    guard let ref = URL.lifeRef(url) else { return .systemAction }
                    let activeAskRef: String? =
                        if case .ask(let presentation) = state.door.topField {
                            cards.openedAsk(for: presentation.id)
                        } else {
                            nil
                        }
                    let kind: String? = activeAskRef.flatMap {
                        cards.askOnAMatter($0)?.requestForOwner?.linkKind(for: ref)
                    }
                    open(ref, name: URL.lifeName(url), kind: kind)
                    return .handled
                }
            )
            .mapsMenu(Bindable(state).addressToOpen, opens: mapsApps, open: openInMaps)
            .font(.body15)
            .tint(Palette.fg)
    }

    private func wireForegroundNotifier(state: RootViewState) {
        let door = state.door
        capture.notifier.isChatRefVisible = { [door, messaging] chatRef in
            guard UIApplication.shared.applicationState == .active else { return false }
            if door.isRootVisible(.messaging) { return true }
            guard let chatRef, let ref = ChatRef(chatRef), let front = door.chatInFront else { return false }
            let target = ChatPageTarget.chat(ref)
            return front == target || messaging.page(front).merges(target)
        }
        capture.notifier.presentForegroundToast = { [toasts, weak notifier = capture.notifier, cards] spec in
            let pairing = cards.pairing
            let mark: Glyph.Mark =
                switch spec.kind {
                case .chatMessage, .draftReady: .chat
                case .card: .card
                case .reminder, .exactAlert: .bell
                case .heyLife: .wave
                case .appointment: .calendar
                case .pendant: .pendant
                case .hostUpdate: .computer
                case .other: .life
                }
            let action = spec.route.map { route in
                Toast.Action(label: "Open") { [weak notifier] in
                    guard cards.pairing == pairing else { return }
                    notifier?.open?(route)
                }
            }
            let toast = Toast(
                mark: mark,
                title: spec.title,
                detail: spec.detail,
                action: action,
                accessibilityID: "toast.notification.\(spec.subjectKey)")
            toasts.post(toast, about: .notification(spec.subjectKey), stay: .seconds(5))
        }
    }

    private func handleNotificationRoute(_ route: NotificationRoute, state: RootViewState) {
        let door = state.door
        if case .chatMessagesRemoved = route {} else { onboarding.isAgain = false }
        dismissKeyboard()
        switch route {
        case let .requestForOwner(pushId, card, origin, client, name):
            if card == nil {
                let draft = DraftLandingPresentation.Subject.draft(pushId: pushId, name: name)
                door.replace(with: .messaging(.draftLanding(.init(subject: draft, life: origin, client: client))))
            } else if let request = OwnerRequestNotification.decodeRequestForOwner(
                card, pushId: pushId, life: origin, client: client, pairedWith: life.pairedLife?.target),
                request.isBrokenSetup
            {
                toThread()
                door.openFix(of: request, zoom: .system)
            } else if !showsDedicatedOnboarding, life.pairedLife != nil,
                let held = life.holdNotifiedAsk(pushId: pushId, kept: card, origin: origin, client: client),
                !cards.isWithdrawn(held.ref), !cards.isQueued(held.ref),
                let screen = held.computerScreen(isOutOfReach: life.isOutOfReach)
            {
                door.replace(with: .computer(.screen(screen)))
            } else {
                openNotificationCard(pushId: pushId, card: card, origin: origin, client: client)
            }
        case let .chatMessage(pushId, chatRef, origin, client):
            Task {
                if let resolved = await life.resolveNotifiedChat(
                    pushId: pushId, chatRef: chatRef, origin: origin, client: client)
                {
                    door.replace(with: .messaging(.chatPage(ChatPagePresentation(target: .chat(resolved)))))
                } else {
                    toThread()
                }
            }
        case .chatMessagesRemoved:
            break
        case let .appointment(pushId, kept, origin, client):
            Task {
                await door.openNotifiedAppointment(
                    pushId: pushId, kept: kept, origin: origin, client: client, life: life)
            }
        case let .exactAlert(pushId, origin, client):
            Task {
                await door.openExactAlert(
                    pushId: pushId, stamp: PairingStamp(life: origin, client: client),
                    allowsChat: !showsDedicatedOnboarding, life: life
                ) { toThread() }
            }
        case .pendant:
            door.replace(with: .pendant(.home))
        case .hostUpdate:
            door.replace(with: .settings(.page(.updates)))
        case .hostMove:
            if let paired = life.pairedLife {
                hostMove.markMoving(for: paired.target)
            }
            openHostMoveScanner(autoScan: true, state: state)
        case let .thread(pushId, entryId, origin, client):
            let trustedEntryId: Int? =
                PairingStamp(life: origin, client: client).isMismatched(life.pairedLife) ? nil : entryId
            toThread()
            thread.focusExchange(entryId: trustedEntryId, calendar: Calendar.current)
            life.prepareThreadForNotificationTap(
                pushId: pushId, entryId: trustedEntryId, calendar: Calendar.current)
            readForTap(pushId: pushId, entryId: trustedEntryId)
        case .removed:
            toThread()
            thread.scroll.go(.bottom)
            readForTap()
        }
    }

    func threadLiveVoice(isNaming: Bool, isEditingDraft: Bool, state: RootViewState) -> ComposerLiveVoice? {
        guard fieldOwner(state: state) == .thread, !isNaming, !isEditingDraft, liveVoice.info != nil else {
            return nil
        }
        return ComposerLiveVoice(
            isAvailable: true,
            isActive: talk.isOpen,
            start: { startLiveVoice(greets: false) }
        )
    }

    private func startLiveVoice(greets: Bool) {
        liveVoice.start(greets: greets, library: library) { from, to in
            await sync.perform(.playbackQuiet(from: from, to: to))
        }
    }

    /// He asked Life to talk, in thread entry `entry`: only with the app in front, where iOS lets it open the microphone.
    private func startLiveVoice(askedIn entry: Int) {
        guard UIApplication.shared.applicationState == .active, liveVoice.info != nil,
            liveVoice.takeAsk(entry)
        else { return }
        startLiveVoice(greets: true)
    }

    func readForTap(pushId: String? = nil, entryId: Int? = nil) {
        Task {
            if let ask = await life.readForTap(pushId: pushId, entryId: entryId, calendar: Calendar.current) {
                startLiveVoice(askedIn: ask)
            }
        }
    }

    func cardPushed() {
        Task {
            async let asks: Void = life.refreshItems()
            async let badge: Void = messaging.cardPushed()
            _ = await (asks, badge)
        }
    }

    func answerLanded(state: RootViewState) {
        state.suggestionFollowUpTask?.cancel()
        state.suggestionFollowUpTask = Task {
            async let design: Void = life.refreshDesignCatalog()
            async let asks: Void = life.refreshItems()
            // An answer may have handed work on: a worker's turn starts, and the session pill shows it.
            async let work: Void = life.refreshAgentWork()
            _ = await (design, asks, work)
            // T3 samples prompt suggestions asynchronously after turn completion (5 s server bound).
            for delay in Self.promptSuggestionRecheckDelays {
                guard !Task.isCancelled, thread.offeredPromptSuggestion == nil, !thread.isWorking, state.text.isEmpty
                else {
                    return
                }
                do { try await Task.sleep(for: delay) } catch { return }
                guard !Task.isCancelled, thread.offeredPromptSuggestion == nil, !thread.isWorking, state.text.isEmpty
                else {
                    return
                }
                await life.refreshItems()
            }
        }
    }

    /// Handles a `life://` URL from `.onOpenURL`, pasted links or E2E launch arguments. `isInApp`: he tapped it in the
    /// app, so a place in Settings opens over where he is, and back returns there.
}

struct RootLifecycle: ViewModifier {
    let root: RootView
    let state: RootViewState
    func body(content: Content) -> some View { root.applyRootLifecycle(content, state: state) }
}
