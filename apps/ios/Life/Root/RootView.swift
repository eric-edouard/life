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

/// The whole app: once paired and past onboarding, three tabs (Life's bare tabs under the field, `CompactTabs`, unless
/// the system has a vertical bar on the right edge, the Duo open on its side or folded and held sideways: there the
/// system's own tabs; never a sidebar, owner 18 Dec 2026): Life, a pure chat with a bottom input bar and a top-right
/// Pendant dot, Asks, Matters, and Profiles pushed natively over it (`OutsideThread`); and
/// Messaging, his chats (`MessagingTab`); and Search, anything but his chats (`SearchTab`). Before that, onboarding alone, no tab bar.
struct RootView: View {
    private struct UpdateWatch: Equatable {
        let pairing: PairedLife?
        let revision: Int
    }

    private struct OverlayContext {
        var kind = ThreadWireEntry.About.Kind.request
        /// How a closed card stands (`RequestThreadItem.replyLine`).
        var line: String?
        let ref: String
        let title: String
        let matter: String?
        let prompt: String
    }

    private static let shortMatterPromptLimit: Int = 18
    private static let promptSuggestionRecheckDelays: [Duration] = [.seconds(2), .seconds(4)]

    @Environment(SyncStore.self) private var sync
    @AppStorage(Appearance.key) private var appearance = Appearance.auto
    @Environment(LifeStore.self) var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(MessagingStore.self) private var messaging
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(HostMoveState.self) private var hostMove
    @Environment(PartyBook.self) private var parties
    @Environment(Toasts.self) private var toasts
    @Environment(LiveVoiceSession.self) private var talk
    @Environment(ReadStore<PersonNow>.self) private var person
    @Environment(ReadStore<Matter>.self) private var matters
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(LifeThread.self) private var thread
    @Environment(ReadStore<DesignCatalog>.self) private var designs
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(CaptureStore.self) private var capture
    @Environment(\.library) private var library
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    /// What is open over the thread: only `OutsideThread`'s cases.
    @State private var door = OutsideThreadDoor()
    @Namespace private var pageZoom
    @State private var links = RootLinks()
    /// The address tapped in a chat, while he picks its maps app.
    @State private var addressToOpen: String?
    /// A password field on a page has focus (`SecretFieldFocused`): no Ask Life field.
    @State private var isTypingSecret = false
    @State private var text = ""
    /// Photos and files picked for his next ask (sent with it once Life takes files).
    @State private var attachments: [AskAttachment] = []
    /// "Talk to Life" opened the app: the main field starts listening once, and takes it back.
    @State private var startsTalking = false
    /// Life's thread's dictation and its pages' (never shared with chats).
    @State private var dictations = LifeDictations()
    @FocusState private var isAsking: Bool
    @State private var chatInteraction = ChatInteraction.defaultValue
    private var isComposerFocused: Bool { isAsking || chatInteraction == .typing }
    /// The software keyboard is up (the field's, the search's or a composer's): the compact tabs give it the room.
    @State private var isKeyboardUp = false
    /// The field focused with no software keyboard come up for it (a hardware keyboard, dictation).
    @State private var isFocusedWithoutKeyboard = false
    /// The home indicator's room, the keyboard's never in it.
    @State private var homeIndicatorRoom: CGFloat = 0
    /// Whether the setup interview is asking for his words in the thread.
    @State private var isInterviewShown = false
    /// Bounded post-answer refresh task waiting for T3's ephemeral prompt suggestion (2 s and 6 s).
    @State private var suggestionFollowUpTask: Task<Void, Never>?
    /// Empty unverified spoken refusals already seen (seeded on first load so historical refusals never resurface).
    @State private var seenUnverifiedRefusalIDs: Set<UUID>? = nil
    /// Timestamp watermark of the initial thread load so loading earlier history never resurfaces old refusals.
    @State private var voiceRefusalBaselineAt: Date? = nil
    /// Latest newly-arrived unverified spoken refusal surfaced in the composer instead of a ghost thread row.
    @State private var voiceRefusalNoticeID: UUID? = nil
    /// The native controls stay put while the navigation title can move with the scroll.
    @State private var settingsCenterY: CGFloat?
    /// Where the Life tab starts under the screen's top.
    @State private var lifeTabTop: CGFloat = 0
    /// Whether the main session pill is expanded in place.
    @State private var isSessionPillExpanded = false
    /// Active setup-line notice, observed without mounting a zero-height top `safeAreaBar`.
    @State private var setupLine: SetupLine?
    /// Mac sidebar width reported by `MacShell` so `ToastHost` centres over content.
    @State private var toastLeadingInset: CGFloat = 0

    /// Read before building either tab. A tab that has not appeared cannot override the current rail.
    @Environment(\.systemRailEdge) private var sideBar

    private var showsDedicatedOnboarding: Bool {
        !life.isPaired || life.pairOffer?.isFirst == true || onboarding.isAgain
            || (onboarding.record.showsFlow && !onboarding.isPutOff)
    }

    private var visibility: LiveReadVisibility {
        LiveReadVisibility(isActive: scenePhase == .active, isInactive: scenePhase == .inactive)
    }

    private var activeSurface: String {
        if showsDedicatedOnboarding {
            return life.isPaired ? "onboarding" : "pairing"
        }
        if let modal = door.modals.last?.what {
            return Self.surface(of: modal)
        }
        if let top = door.path(of: door.selectedTab).last?.what { return Self.surface(of: top) }
        switch door.selectedTab {
        case .life: return "ask_life"
        case .messaging: return "chat_list"
        case .search: return "other"
        }
    }

    @ViewBuilder func tab(for tab: AppTab) -> some View {
        switch tab {
        case .life: lifeTab
        case .messaging: MessagingTab(settingsCenterY: $settingsCenterY)
        case .search:
            // Another Life: nothing he typed for the last one stays.
            SearchTab(settingsCenterY: $settingsCenterY).id(parties.generation.current)
        }
    }

    private static func surface(of page: OutsideThread) -> String {
        switch page {
        case .settings, .settingsPage, .settingInfo, .settingDetail, .settingsWaiting, .setupStep, .reachComputer,
            .aiSheet, .ownWords, .savedWords, .privacySheet, .phoneSheet, .settingsAsk, .computerSleepNow,
            .computerUnlock, .finishAtComputer, .gallery, .voiceLanguages:
            "settings"
        case .computerBackup: "backup"
        case .computerEncryption: "encryption"
        case .computerScreen: "computer_screen"
        case .browserTurn: "browser_turn"
        case .pendant, .pendantSheet, .pendantLightGuide: "pendant_sync"
        case .pendantPair, .pendantReplace: "pendant_pair"
        case .ownerVoiceClips: "voice_setup"
        case .pairOtherOptions: "pairing"
        case .ask: "card_action"
        case .matter, .matterHistory: "matter"
        case .profile: "person"
        case .artifact: "artifact_preview"
        case .chatPage, .chatInfo, .messageVersions, .forward, .sendRecovery: "chat_send"
        case .archivedChats: "chat_list"
        default: "other"
        }
    }

    var body: some View {
        ZStack {
            if showsDedicatedOnboarding {
                OnboardingFlowView()
                    .transition(.opacity)
            } else {
                authenticated {
                    Group {
                        if isTabBarAtBottom {
                            TabStack(selection: door.selectedTab) { tab(for: $0) }
                        } else {
                            // The system's own bar, on the Duo's vertical rail.
                            TabView(selection: tabSelection) {
                                // Life's own L and bubble (`Glyph.bubble`), never a house. The L is one filled shape, quieter
                                // in the bar's secondary tint when not chosen; the others are outlined until chosen, so the
                                // choice never rests on the lens alone.
                                Tab(value: AppTab.life) {
                                    tab(for: .life)
                                        .toolbarVisibility(systemTabBar, for: .tabBar)
                                } label: {
                                    Label(GlanceCopy.life, image: "tab.life")
                                }
                                .accessibilityIdentifier(AID.lifeTab)
                                Tab(value: AppTab.messaging) {
                                    tab(for: .messaging)
                                        .toolbarVisibility(systemTabBar, for: .tabBar)
                                } label: {
                                    let isOn: Bool = door.selectedTab == .messaging
                                    Label(GlanceCopy.messaging, image: isOn ? "tab.messaging" : "tab.messaging.outline")
                                }
                                .badge(messaging.list.unreadChats ?? 0)
                                .accessibilityIdentifier(AID.messagingTab)
                                // Never the system's search role: it sets the tab apart, at the other end of the bar.
                                Tab(value: AppTab.search) {
                                    tab(for: .search)
                                        .toolbarVisibility(systemTabBar, for: .tabBar)
                                } label: {
                                    let isOn: Bool = door.selectedTab == .search
                                    Label(GlanceCopy.search, image: isOn ? "tab.search" : "tab.search.outline")
                                }
                                .accessibilityIdentifier(AID.searchTab)
                            }
                            // The chosen tab in cream (`fg`), never the system's white or blue.
                            .tint(Palette.fg)
                        }
                    }
                    // Drawn once over every tab in the room each page's own bottom `safeAreaBar` (`CompactTabsSlot`)
                    // reserves, so every vertical scroll view owns its native `.soft` bottom scroll-edge blur directly.
                    // Stay pinned at the screen bottom while fading out behind a rising keyboard.
                    .overlay(alignment: .bottom) { CompactTabs() }
                    .environment(\.areCompactTabsShown, areCompactTabsShown)
                    .environment(\.homeIndicatorRoom, homeIndicatorRoom)
                    .environment(\.nativeTopBarCenterY, settingsCenterY)
                    .background {
                        Color.clear.ignoresSafeArea(.keyboard).onGeometryChange(for: CGFloat.self) {
                            $0.safeAreaInsets.bottom
                        } action: { next in
                            if abs(homeIndicatorRoom - next) > 0.5 { homeIndicatorRoom = next }
                        }
                    }
                    // The software keyboard hides them on its own notice, never on the field's focus a beat before it, so
                    // their room goes as the keyboard lifts the field (on its spring, `Motion.keyboardRoom`) and the field only
                    // ever moves up; it gives it back as soon as the keyboard starts down (a pan dismissal's release).
                    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) {
                        notice in
                        // Freeze keyboard/tab chrome while inactive/backgrounded (App Switcher, Control Center) so
                        // remote InputUI scene detach never flashes or toggles `CompactTabs`.
                        guard scenePhase == .active else { return }
                        // Turning the Duo posts a show notice for a keyboard of no height, ending under the screen: not up.
                        let end = notice.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect
                        let screen = (notice.object as? UIScreen)?.bounds
                        isKeyboardUp = end.map { KeyboardNotice.isOnScreen(end: $0, screen: screen) } ?? true
                    }
                    .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) {
                        _ in
                        guard scenePhase == .active else { return }
                        isKeyboardUp = false
                    }
                    // The field focused and no software keyboard came (a hardware keyboard, dictation): hidden all the same.
                    .task(id: isComposerFocused) { await observeHardwareKeyboard() }
                }
                // Every toast, over every tab and every page pushed on them, floating at the top over whatever is there
                // (the owner's rulings, 17 Dec 2026). Life out of reach is the first to post one.
                .onPreferenceChange(ToastLeadingInsetKey.self) { toastLeadingInset = $0 }
                .overlay(alignment: .top) { ToastHost(setupLine: visibleSetupLine) }
                // His dictation for Life, going on while he is away from its field: never over the thread.
                .overlay(alignment: .bottom) {
                    DictationBar(dictations: dictations, isAway: isAwayFromLife) { toThread() }
                }
                .environment(dictations)
                .environment(\.dictationBarRoom, isAwayFromLife && dictations.hasBar ? DictationBar.room : 0)
                .environment(\.toastLeadingInset, toastLeadingInset)
                .environment(\.isToastHostCovered, !door.modals.isEmpty)
                .connectionToast()
                .spokenListeningToast()
                .transition(.opacity)
            }

            LaunchSplashOverlay()
        }
        .motion(Motion.onboardingStep, value: showsDedicatedOnboarding)
        .onPreferenceChange(ChatInteraction.self) { chatInteraction = $0 }
        .onPreferenceChange(SecretFieldFocused.self) { typing in Motion.animate { isTypingSecret = typing } }
        // Dismiss when the page changes unless Search stays beside the preview.
        .onChange(of: door.shown.count) {
            if !door.keepsSearchFocus {
                dismissKeyboard()
            }
        }
        // Nor over the other tab: a focused Life field never keeps it up over the chat list.
        .onChange(of: door.selectedTab) { old, _ in
            dismissKeyboard()
            if let edit = cards.draftEdit(), edit.isAnsweringCard { cards.setAsideDraftEdit(edit.ref) }
            if old == .life { thread.closeReopenedQuestions() }
        }
        // A dictation goes on wherever he goes. Only a Send for a page he left waits for him, in its field.
        .onChange(of: isLifeComposerVisible) { _, visible in
            if !visible, fieldOwner != .thread || activeDraftEdit != nil { dictationRun.dictation.disarmSend() }
        }
        .onChange(of: dictations.thread.dictation.landed) { _, landed in landAside(landed, of: dictations.thread) }
        .onChange(of: dictations.page.dictation.landed) { _, landed in landAside(landed, of: dictations.page) }
        .onChange(of: dictations.thread.dictation.problem) { _, problem in
            // Unsure words landed: the bar says where.
            guard isAwayFromLife, let problem, problem != .unsure,
                dictations.thread.dictation.recoveryTarget == ComposerOwner.thread.recoveryTargetKey
            else { return }
            dictations.ending = .failed(problem.title)
        }
        .onChange(of: isAwayFromLife) { if !isAwayFromLife { dictations.ending = nil } }
        .onChange(of: dictations.threadRecordsSince) { _, since in
            life.dictationChanged?(since, scenePhase != .active)
        }
        .onChange(of: fieldOwner) { old, new in
            handleComposerOwnerChange(from: old, to: new)
        }
        .onChange(of: showsDedicatedOnboarding, initial: true) { was, shown in
            door.isInSetup = shown
            if shown, !was { dictations.stop() }
        }
        // Back after 5 minutes away, the app is on Life again; sooner, on the tab he left; on a link's or push's tab.
        .onChange(of: scenePhase) { _, phase in
            life.dictationChanged?(dictations.threadRecordsSince, phase != .active)
            if phase == .background {
                life.leaveCurrentSurface()
                life.endSession()
                door.wentAway(at: life.now())
                thread.wentToBackground()
                thread.closeReopenedQuestions()
                life.uploads.left()
                life.resetHiddenStateForBackground(door: door)
            } else if phase == .active {
                door.cameBack(at: life.now())
                life.uploads.cameBack()
                showShare()
            }
        }
        // Something only the computer can allow first: the sheet shows it, wherever Unlock was tapped.
        .onChange(of: life.unlock.gate) { _, gate in
            if PhoneServices.canUnlockComputer, gate != nil { door.open(.computerUnlock, zoom: .system) }
        }
        .onChange(of: activeSurface) { _, surface in
            if scenePhase == .active { life.enterSurface(surface) }
        }
        // Focus the single persistent AskField when entering draft-edit mode, and dismiss keyboard when leaving it.
        .onChange(of: cards.draftEdit()) { old, edit in
            if edit != nil {
                // One Life did not take opens again even where he has left its page: no keyboard for it there.
                if activeDraftEdit != nil { isAsking = true }
            } else if old != nil {
                isAsking = false
            }
        }
        .onChange(of: door.fieldPages.map(\.id)) {
            // Only actual push/dismiss clears naming, opened asks, or unmounted draft edits; tab switches keep them.
            let mountedIDs = Set(door.fieldPages.compactMap(\.what.askID))
            let mountedRefs = Set(door.fieldPages.compactMap { askRef(of: $0.what) })
            cards.reconcileMountedAskPages(mountedIDs: mountedIDs, mountedRefs: mountedRefs)
        }
        .environment(\.designCatalog, designs.value ?? .builtIn)
        .environment(\.draftFileOpening, links.draftFiles { draftFileOpening })
        .environment(\.pageZoom, pageZoom)
        .outsideThreadDoor(door)
        // Around the door, so its sheets and covers read it too: their Close is the system's on that rail.
        .environment(\.hasTrailingSideBar, sideBar == .trailing)
        .catalystModalEnvironment(
            designCatalog: designs.value ?? .builtIn,
            draftFileOpening: links.draftFiles { draftFileOpening },
            pageZoom: pageZoom
        )
        .modifier(
            ThreadObserver(
                thread: thread, life: life, attachments: $attachments,
                onAnswer: answerLanded,
                onEntriesChanged: reconcileVoiceRefusalNotice,
                onBubbleChanged: {
                    if thread.heyLifeBubble != nil { voiceRefusalNoticeID = nil }
                }
            )
        )
        .environment(\.phoneLayout, phoneLayout)
        .environment(\.softwareKeyboardUp, isKeyboardUp)
        .preferredColorScheme(appearance.scheme)
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            life.beginSession()
            life.enterSurface(activeSurface)
            sync.becameActive()
            if life.isPaired { await messaging.readListFirst(on: door.selectedTab) }
            await life.refreshOnForeground()
            // Asked by the pendant while the app was away, and read before it came forward.
            if let ask = thread.spokenLiveVoiceAsk { thread.onSpokenLiveVoiceAsk?(ask) }
            await flushOnReconnect()
            await thread.keepWarm()
            // On its own: Life's first message never waits for it, nor it for Life.
            proveWebAddress()
            await thread.opened(
                field: ComposerRest(
                    text: text, isFocused: isAsking,
                    isDictating: sync.isDictating || thread.heyLifeBubble != nil,
                    hasAttachments: !attachments.isEmpty))
        }
        // A new card's push reads the asks again; a tapped notification opens the full-screen Ask directly with zero
        // flash of chat and zero keyboard autofocus.
        // Developer reporting: a pairing's states until its first sync, onboarding over or not.
        .modifier(PairingReports())
        .onChange(of: capture.cardPushes) {
            cardPushed()
        }
        .task(
            id: UpdateWatch(pairing: visibility.isOnScreen ? life.pairedLife : nil, revision: hostUpdates.revision)
        ) {
            guard visibility.isOnScreen, let paired = life.pairedLife, let exchange = life.hostExchange else { return }
            await hostUpdates.follow(paired, exchange: exchange)
        }
        // Messaging's held poll while its tab shows; the tab badge's reads while Life is; neither in the background
        // nor before a pairing.
        .onChange(
            of: MessagingFront(
                visibility: life.isPaired ? visibility : .offScreen,
                tab: door.selectedTab), initial: true
        ) {
            _, front in messaging.follow(front.visibility, tab: front.tab)
        }
        // A draft for the chat he is looking at lands on it: no banner says so again.
        .onAppear {
            life.readScreenInFront = { [door, cards] in door.screenInFront(cards: cards) }
            life.askForUnlockPassword = { [door, unlock = life.unlock] in
                guard !unlock.isAwaitingPassword else { return false }
                unlock.isAwaitingPassword = true
                // However the sheet goes, the door says so, once.
                await withCheckedContinuation { gone in
                    door.open(.computerUnlock, zoom: .system) { gone.resume() }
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
            capture.notifier.isHiddenSubject = { [life] route, info in
                life.isNotificationHidden(route: route, userInfo: info)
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
            wireForegroundNotifier()
        }
        // Suppress thread/Hey Life notification banners & post-send continuations while on the main Life thread.
        .onChange(of: visibility.isOnMainThread(isTopLayer: door.isRootVisible(.life)), initial: true) {
            _, onThread in
            capture.notifier.isOnMainThread = onThread
            thread.isOnMainThread = onThread
        }
        .task(id: door.isRequestInFront && scenePhase != .background) { await noteLooking() }
        // His "Hey Life" ask as soon as Life hears it, then its steps, whatever became of its bubble.
        .task(id: visibility.isOnScreen && life.isPaired) {
            guard visibility.isOnScreen, life.isPaired else { return }
            await life.refreshLiveVoice()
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
            text = ""
            isAsking = false
            attachments = []
            dictations.pairingChanged()
            dismissKeyboard()
            door.closeAll(animated: false)
        }
        // The field's words go with the page they were for (`AskField`), and so does the answer they reply to.
        .onChange(of: door.topField == nil) { (thread.replyTarget, thread.changedReminder) = (nil, nil) }
        .onChange(of: changedReminder) { _, changed in
            if changed != nil {
                isAsking = true
            } else if door.topField == nil, text.isEmpty, thread.replyTarget == nil {
                isAsking = false
            }
        }
        // The keyboard put away with nothing written leaves the change.
        .onChange(of: isAsking) {
            if !isAsking, text.isEmpty { Motion.animate { thread.changedReminder = nil } }
        }
        .onChange(of: capture.routeToOpen, initial: true) {
            guard let route = capture.routeToOpen else { return }
            capture.routeToOpen = nil
            handleNotificationRoute(route)
        }
        .onChange(of: scenePhase == .active && life.hasPath, initial: true) { _, available in
            thread.canReconnect = available
        }
        .onChange(of: life.hasPath) {
            life.noteReach()
            if life.hasPath, scenePhase == .active { reconnected() }
            if life.hasPath, visibility.isOnScreen, life.isOutOfReach { refreshItems() }
        }
        .onChange(of: life.isOutOfReach) {
            guard !life.isOutOfReach else { return }
            reconnected()
            // The thread's first read failed meanwhile and nothing else repeats it.
            if cards.read.value == nil { refreshItems() }
        }
        .onChange(of: life.isOutOfReach, initial: true) { life.noteReach() }
        // `life://pair?...` opens Pair inside Settings when already paired, else first-run onboarding;
        // `life://open?ref=...` or `life://open?screen=...` replaces any open modal/overlay directly with zero flash.
        .onOpenURL { openAppURL($0) }
        .onLoginTransfer { door.openLoginImport(.transfer($0)) }
        #if DEBUG
            .onChange(of: scenePhase == .active, initial: true) { _, isActive in
                if isActive, let link = E2E.takeOpenURL() { openAppURL(link) }
            }
        #endif
        // A `life:` link in Life's words (`life-open:`, made by `[Inline].styled`) or an in-app `life://` URL opens here.
        .environment(
            \.openURL,
            links.openURL { url in
                if url.scheme == "life" {
                    openAppURL(url, isInApp: true)
                    return .handled
                }
                if let address = MapsApp.address(in: url) {
                    openInMaps(address)
                    return .handled
                }
                guard let ref = URL.lifeRef(url) else { return .systemAction }
                let activeAskRef: String? =
                    if case .ask(let presentation) = door.topField { cards.openedAsk(for: presentation.id) } else {
                        nil
                    }
                let kind: String? = activeAskRef.flatMap {
                    cards.askOnAMatter($0)?.requestForOwner?.linkKind(for: ref)
                }
                open(ref, name: URL.lifeName(url), kind: kind)
                return .handled
            }
        )
        .mapsMenu($addressToOpen, opens: mapsApps, open: openInMaps)
        .font(.body15)
        .tint(Palette.fg)
    }

    private var mapsApps: [MapsApp] {
        MapsApp.offered { app in
            app.probe.map { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) } ?? false
        }
    }

    /// Past the motion of what comes over a request.
    static let lookedAway = Duration.milliseconds(600)
    /// A draft his own message replaced keeps its place while he looks, then settles out of sight.
    private func noteLooking() async {
        let isLooking = door.isRequestInFront && scenePhase != .background
        if !isLooking, scenePhase != .background {
            do { try await Task.sleep(for: Self.lookedAway) } catch { return }
        }
        cards.isLookedAt = isLooking
    }

    /// An address tapped in a chat: at once in the one maps app here, else he picks.
    private func openInMaps(_ address: String) {
        let apps = mapsApps
        if apps.count == 1, let only = apps.first { openInMaps(only, address) } else { addressToOpen = address }
    }

    private func openInMaps(_ app: MapsApp, _ address: String) {
        guard let url = app.url(for: .init(address: "", name: address)) else { return }
        UIApplication.shared.open(url)
    }

    /// Routes system `TabView` taps (e.g. Duo vertical rail) through the same tab-switch and root-pop behavior as
    /// `CompactTabs`, doing nothing when already at a tab's root.
    private var tabSelection: Binding<AppTab> {
        Binding(
            get: { door.selectedTab },
            set: { tab in
                door.selectOrReselect(tab)
            }
        )
    }

    /// The Life tab: the thread at the root of its `NavigationStack`, Asks, Matters, Profiles and files pushed on it.
    private var lifeTab: some View {
        lifeEnvironment(lifeStack)
            .modifier(
                MainSessionPillHost(
                    settingsCenterY: sideBar == nil ? settingsCenterY : nil,
                    isVisible: isSessionPillVisible,
                    isExpanded: $isSessionPillExpanded
                )
            )
            .onGeometryChange(for: CGFloat.self) {
                $0.frame(in: .global).minY
            } action: { next in
                if sideBar != nil, abs(lifeTabTop - next) > 0.5 { lifeTabTop = next }
            }
            .onChange(of: sideBar) { _, rail in
                if rail != nil { settingsCenterY = nil }
            }
            .onChange(of: sizeClass) { _, _ in
                settingsCenterY = nil
            }
    }

    private var isSessionPillVisible: Bool {
        door.isRootVisible(.life) && !showsDedicatedOnboarding && !(phoneLayout == .desktop && life.isOutOfReach)
    }

    /// What stands between the pill and the words resting under it: on the rail, as much as between the screen's top and
    /// the pill (the owner, 25 Dec 2026).
    private var roomUnderPill: CGFloat {
        sideBar == nil ? Metrics.Spacing.m : lifeTabTop + MainSessionPillHost.railTop
    }

    /// `lifeRoot` is the platform's (`Mac/`, `Phone/`), so the phone's view type never holds the desktop's tree.
    private var lifeStack: some View {
        lifeRoot(content: { lifeContent }, phone: { phoneLifeStack })
    }

    private var phoneLifeStack: some View {
        PageRouter(path: Bindable(door).lifePath.rootStack) {
            lifeContent
                .navigationBarTitleDisplayMode(.inline)
                .stationaryNavigationBar()
                .modifier(
                    PhoneControls(scope: Self.lifeScope, isRailOnly: isSessionPillExpanded, centerY: $settingsCenterY)
                )
                .toolbar {
                    if sideBar != nil {
                        // On Duo's vertical rail all buttons move to the side; a principal item keeps the top navigation
                        // bar present so iOS renders the native `.soft` top scroll-edge blur behind the session pill.
                        ToolbarItem(placement: .principal) {
                            Color.clear
                                .frame(width: 1, height: Metrics.tapTarget)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
                }
                .navigationDestination(for: OutsideThreadDoor.Shown.self) { page in
                    // Each page takes the bar itself: a bar on the stack doesn't inset the pages' scrolls.
                    // Field pages keep AskField (without bottom tabs when `hidesTabs` is true).
                    if page.what.isFieldPage {
                        OverlayPage(door: door, page: page)
                            .modifier(BarWithTranslationReview { bottomBar(under: page, review: $0) })
                            .environment(\.isTopLayer, door.isTopLayer(page.id, in: page.tab))
                    } else {
                        OverlayPage(door: door, page: page)
                    }
                }
        }
    }

    private var lifeContent: some View {
        ZStack(alignment: .bottom) {
            ThreadView(thread: thread, isInterviewShown: $isInterviewShown, topRoom: roomUnderPill)
                .equatable()
                .id(parties.generation.current)
                .toastsUnderHeader()
                .environment(\.isTopLayer, door.isRootVisible(.life))
                .environment(\.isInThread, true)
            BottomTabBlurOverlay(layer: AppTab.life.rawValue)
            ThreadJumpButton()
        }
        .background {
            Palette.bg.ignoresSafeArea()
            OnboardingAmbientGlow()
        }
        .safeAreaBar(edge: .bottom, spacing: Metrics.Spacing.zero) { bottomBar() }
        .modifier(SetupLineObserver(shown: $setupLine))
    }

    /// Drafts open the same viewer from either navigation stack.
    private var draftFileOpening: DraftFileOpening {
        DraftFileOpening(
            open: { card, index, name, zoomFrom in
                door.open(
                    .file(FilePresentation(name: name, source: .card(card, index: index))),
                    zoom: .of(zoomFrom))
            },
            namespace: pageZoom,
            openChat: { token, name, zoomFrom in
                door.open(.file(FilePresentation(name: name, source: .chat(token))), zoom: .of(zoomFrom))
            },
            openPhotos: { card, items, initialIndex, zoomFrom in
                let fileItems = items.map { item in
                    FileItem(
                        name: item.name,
                        source: .card(card, index: item.index),
                        preview: Thumbnails.image("\(card)/\(item.index)")
                    )
                }
                door.open(
                    .file(FilePresentation(items: fileItems, initialIndex: initialIndex)),
                    zoom: .of(zoomFrom))
            }
        )
    }

    /// On Life's stack, so the thread and every page pushed on it take them.
    func lifeEnvironment(_ stack: some View) -> some View {
        stack
            .modifier(ProvideFillAsk(actions: FillAsk(fill: fillAsk, reply: replyToAnswer, answer: answerInOwnWords)))
            .environment(\.messageTranslationOwner, messaging.list.read.value?.owner)
            .selectionMenu { words in
                [
                    UIAction(title: "Ask Life about this") { _ in
                        fillAsk("> " + words.replacingOccurrences(of: "\n", with: "\n> ") + "\n\n")
                    }
                ]
            }
    }

    private var visibleSetupLine: SetupLine? {
        door.isRootVisible(.life) ? setupLine : nil
    }

    private var screenInFront: MainSessionScreen { door.screenInFront(cards: cards) }

    private var activeOverlayContext: OverlayContext? {
        guard let top = door.topField else { return nil }
        let isAccessibility = dynamicTypeSize.isAccessibilitySize
        let shortAsk = PhoneCopy.askLifeShort
        switch top {
        case .ask(let presentation):
            if case .voices = presentation.kind, cards.openedAsk(for: presentation.id) == nil {
                return OverlayContext(
                    ref: "voices", title: PhoneCopy.voices, matter: nil,
                    prompt: isAccessibility ? "Ask about voices" : "Ask Life about voices")
            }
            if cards.isOpenedAskSettled(id: presentation.id) { return nil }
            guard let ref = cards.openedAsk(for: presentation.id) else { return nil }
            let ask = cards.askOnAMatter(ref)
            let ownerRequest = ask?.requestForOwner
            let title =
                ownerRequest.map { AskLook(requestForOwner: $0).title(fallback: ask?.title ?? "") } ?? ask?.title
                ?? "this ask"
            let prompt: String =
                if case .evidence = presentation.kind, ownerRequest == nil {
                    isAccessibility ? shortAsk : "Ask about this message…"
                } else if ownerRequest?.draft != nil {
                    isAccessibility ? "Change this draft…" : "Ask Life to change this draft…"
                } else if ownerRequest?.group == .voice {
                    "Say who it is"
                } else if let ownerRequest, ownerRequest.isAboutWho {
                    (ownerRequest.networkIdentity?.shownName ?? ownerRequest.askedName ?? ownerRequest.contactsCard?
                        .name
                        ?? ownerRequest.suggestedParty?.name)
                        .map { "Say who \($0) is" } ?? "Say who this is"
                } else {
                    isAccessibility ? shortAsk : "Ask Life about this…"
                }
            return OverlayContext(
                kind: (ownerRequest ?? ask?.asked)?.draft.map { $0.isMail ? .mail : .message } ?? .request,
                line: ask?.replyLine,
                ref: ref,
                title: title,
                matter: ownerRequest?.conversationMatter,
                prompt: prompt
            )
        case .matter(let presentation):
            guard matters[presentation.matterId].value != nil else { return nil }
            let title = presentation.title ?? matters[presentation.matterId].value?.row.name ?? "this matter"
            let prompt: String =
                if !isAccessibility, title.count <= Self.shortMatterPromptLimit {
                    "Ask about \(title)"
                } else {
                    isAccessibility ? shortAsk : "Ask or tell Life about this"
                }
            return OverlayContext(
                kind: .matter,
                ref: presentation.matterId,
                title: title,
                matter: presentation.matterId,
                prompt: prompt
            )
        case .profile(let presentation):
            guard person[presentation.ref].value != nil else { return nil }
            let title = presentation.name ?? parties.byRef[presentation.ref]?.name ?? "this person"
            return OverlayContext(
                kind: .person,
                ref: presentation.ref,
                title: title,
                matter: nil,
                prompt: "Ask Life about \(title)…"
            )
        default:
            return nil
        }
    }

    private var fieldOwner: ComposerOwner {
        ComposerOwner.current(door: door, cards: cards, matters: matters, people: person)
    }
    private var isResolvingOverlay: Bool { !fieldOwner.canSend }
    private var isLifeComposerVisible: Bool {
        !showsDedicatedOnboarding && !isTypingSecret && door.hasLifeComposer
    }

    /// The Life tab's bottom bar, on the thread or under `page`: the field, the compact tabs under it. Behind both,
    /// content softens in the scroll's own edge, as on a chat page (owner, 17 and 23 Dec 2026). The floating scroll-to-bottom button lives in
    /// `lifeStack`'s `ZStack(alignment: .bottom)` so it stays inside hit-testable bounds without ever changing
    /// `safeAreaBar`'s measured height (`docs/design/thread-scroll-acceptance.md` #4).
    /// Under a chat draft's own page, the chat's composer: his words there go to the person, as in the chat.
    func bottomBar(
        under page: OutsideThreadDoor.Shown? = nil, review: Binding<TranslationReview?> = .constant(nil)
    ) -> some View {
        let hasComposer = !isTypingSecret && (page?.what.isFieldPage ?? true)
        return VStack(spacing: Metrics.Spacing.zero) {
            // A file, artifact, Pendant, or Settings screen fills its page: nothing to ask there.
            if hasComposer {
                if let ask = page.flatMap({ askRef(of: $0.what) }).flatMap(cards.askOnAMatter),
                    case .ask? = page?.what, let chat = (ask.requestForOwner ?? ask.asked)?.chatPage,
                    !hostMove.isMoving
                {
                    ChatComposer(target: chat, review: review, ask: ask).id(chat)
                } else {
                    askField(under: page)
                }
            }
            CompactTabsSlot(layer: page?.id.uuidString ?? AppTab.life.rawValue)
        }
        .environment(
            \.isTopLayer,
            page.map { door.isTopLayer($0.id, in: $0.tab) } ?? door.isRootVisible(.life)
        )
        // Transparent top breathing room extends iOS 26's native `.soft` scroll edge blur higher above the composer.
        .padding(.top, hasComposer ? Metrics.Spacing.l : Metrics.Spacing.zero)
    }

    private func askRef(of page: OutsideThread, fallbackAskPages: [UUID] = []) -> String? {
        Self.askRef(of: page, fallbackAskPages: fallbackAskPages, cards: cards, matters: matters)
    }

    @MainActor private static func askRef(
        of page: OutsideThread, fallbackAskPages: [UUID] = [], cards: ThreadRequests, matters: ReadStore<Matter>
    ) -> String? {
        if case .matter(let presentation) = page {
            return cards.composerRef(onMatter: matters[presentation.matterId].value?.requestsForOwner ?? [])
        }
        guard case .ask(let presentation) = page else { return nil }
        return switch presentation.kind {
        case .ref(let id, _, _), .evidence(let id, _, _): cards.latestRef(from: id)
        default:
            cards.openedAsk(for: presentation.id)
                ?? (fallbackAskPages.isEmpty ? nil : cards.openRef(onTop: fallbackAskPages))
        }
    }

    /// The active draft edit when its Ask or matter page is on top, or when editing a live draft inline on the Life
    /// thread root; an edit under another page never hijacks Life's chat field.
    private var activeDraftEdit: DraftEdit? {
        guard !isFieldHeldByPendant else { return nil }
        return Self.activeDraftEdit(door: door, cards: cards, matters: matters, life: life)
    }

    @MainActor private static func activeDraftEdit(
        door: OutsideThreadDoor, cards: ThreadRequests, matters: ReadStore<Matter>, life: LifeStore
    ) -> DraftEdit? {
        guard let edit = cards.draftEdit() else { return nil }
        if edit.isAnsweringCard {
            guard let ask = cards.askOnAMatter(edit.ref), ask.isAnswerable,
                let card = ask.requestForOwner, card.cardVersion == edit.cardVersion
            else { return nil }
            if let top = door.topField {
                return askRef(of: top, fallbackAskPages: door.askPages, cards: cards, matters: matters) == edit.ref
                    ? edit : nil
            }
            return door.selectedTab == .life && cards.canAnswerCardInThread(edit.ref, cardVersion: edit.cardVersion)
                ? edit : nil
        }
        if let top = door.topField {
            return askRef(of: top, fallbackAskPages: door.askPages, cards: cards, matters: matters) == edit.ref
                ? edit : nil
        }
        guard door.selectedTab == .life,
            cards.canEditDraftInThread(
                edit.ref,
                isDiscarded: { card in
                    life.isDraftDiscarded(card.ref, cardVersion: card.cardVersion, options: card.options)
                })
        else { return nil }
        return edit
    }

    private var activeNamingRef: String? {
        guard let naming = cards.naming, let top = door.topField,
            askRef(of: top, fallbackAskPages: door.askPages) == naming
        else { return nil }
        return naming
    }

    /// The field of what he sees: the thread's run is the pages' too, unless a dictation of the thread's goes on.
    private var dictationRun: FieldDictationRun { dictationRun(of: fieldOwner) }

    private func dictationRun(of owner: ComposerOwner) -> FieldDictationRun {
        owner == .thread || (!dictations.isThreadKept && owner.continuesComposer(into: .thread))
            ? dictations.thread : dictations.page
    }

    @ViewBuilder
    private func askField(under page: OutsideThreadDoor.Shown?) -> some View {
        if hostMove.isMoving {
            HostMovePausedBar(
                onConnect: { openHostMoveScanner(autoScan: true) },
                onManualCode: { openHostMoveScanner(autoScan: false) }
            )
            .composerBarInsets(sideBar: sideBar, isKeyboardUp: isKeyboardUp)
        } else {
            // While naming or editing a draft on the active tab's top page, the field binds directly to `ThreadRequests`'s
            // own state (`namingWords` / `draftEditWords`) so the visible text has one owner until accepted or cancelled.
            // Under a page, the thread's field stays as he left it while its dictation goes on.
            let isKept =
                page == nil && fieldOwner != .thread && dictations.isThreadKept && !door.isRootVisible(.life)
            let isNaming = !isKept && activeNamingRef != nil
            let edit = isKept ? nil : activeDraftEdit
            let owner = isKept ? .thread : fieldOwner
            let isEditingDraft = edit != nil
            let fieldText: Binding<String> =
                if isNaming {
                    Binding(get: { cards.namingWords }, set: { cards.namingWords = $0 })
                } else if isEditingDraft {
                    Binding(get: { cards.draftEditWords() }, set: { cards.setDraftEditWords($0) })
                } else if isKept {
                    Binding(get: { dictations.held?.text ?? text }, set: { dictations.held?.text = $0 })
                } else {
                    $text
                }
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                if let changedReminder, changedReminder.asks == .change {
                    ReminderChanges(reminder: changedReminder.reminder) { send($0, owner: owner, edit: edit) }
                        .disabled(!text.isEmpty)
                        .appears(Motion.fade)
                }
                AskField(
                    owner: owner,
                    text: fieldText,
                    attachments: isKept
                        ? Binding(
                            get: { dictations.held?.attachments ?? attachments },
                            set: { dictations.held?.attachments = $0 }) : $attachments,
                    look: edit.flatMap { cards.askOnAMatter($0.ref)?.requestForOwner?.draft }
                        .flatMap { $0.isMail ? nil : .of($0.channel) },
                    canAttach: !isNaming,
                    canTakeShares: door.isTopLayer(nil, in: .life), startsTalking: startsTalking ? $startsTalking : nil,
                    // Only show Stop on the main Life thread; Request/Matter/Profile overlays always show Send (and steer).
                    isWorking: fieldOwner == .thread && thread.canStop && !isNaming,
                    isFocused: $isAsking,
                    contextPrompt: isNaming
                        ? "Type or say their name"
                        : changedReminder?.asks.prompt ?? (isKept ? nil : activeOverlayContext?.prompt)
                            ?? (isAnsweringQuestion ? "Your answer" : nil),
                    spokenPrompt: isNaming ? nil : changedReminder?.spokenPrompt,
                    promptSuggestion: thread.offeredPromptSuggestion,
                    pendant: pendantComposer,
                    pendantNotice: edit == nil ? pendantNotice : nil,
                    draftEdit: edit,
                    send: isNaming
                        ? { _, _ in
                            isAsking = false
                            UIApplication.shared.sendAction(
                                #selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                            let target = life.pairedLife
                            Task { await life.nameTyped(for: target) }
                        } : { send($0, owner: owner, edit: edit, input: $1) },
                    onQueue: fieldOwner == .thread && thread.canStop && !isNaming && !isEditingDraft
                        && !isAnsweringQuestion
                        ? { queueSend($0, input: $1) } : nil,
                    stop: { Task { await thread.stop() } },
                    cancelDraftEdit: cancelDraftEdit,
                    messageTarget: replyBar,
                    cancelMessageTarget: {
                        Motion.animate { thread.replyTarget = nil }
                    },
                    liveVoice: threadLiveVoice(isNaming: isNaming, isEditingDraft: isEditingDraft),
                    liveVoiceSession: fieldOwner == .thread ? talk : nil,
                    pickQuickEdit: { label in
                        cards.setDraftEditWords(label)
                        send(label, owner: owner, edit: edit)
                    },
                    dictationRun: isKept ? dictations.thread : dictationRun
                )
            }
            .composerBarInsets(sideBar: sideBar, isKeyboardUp: isKeyboardUp)
        }
    }

    /// A pendant ask holds the thread's field; words he typed keep it (`AskComposer.isPendantActive`).
    private var isFieldHeldByPendant: Bool { pendantComposer != nil && text.isEmpty }

    /// The answer he replies to, over the thread's field alone; a pendant ask in that field is not the reply.
    private var replyBar: FieldBar.Kind? {
        guard door.topField == nil, !isFieldHeldByPendant, let target = thread.replyTarget else { return nil }
        return target.question == nil ? .replying(to: "Life", quote: target.quote) : .answering(question: target.quote)
    }

    private var isAnsweringQuestion: Bool {
        if case .answering = replyBar { true } else { false }
    }

    /// The reminder his next words are about, in the thread's field alone.
    private var changedReminder: LifeThread.ChangedReminder? {
        door.topField == nil && !isFieldHeldByPendant ? thread.changedReminder : nil
    }

    private var pendantComposer: PendantComposer? {
        guard door.topField == nil, let ask = thread.heyLifeBubble, ask.sent == nil else { return nil }
        switch ask.phase {
        case .listening, .transcribing:
            return PendantComposer(
                ask: ask,
                send: { thread.sendHeyLifeWords() },
                // One animation for the field, its bar and the thread over it: they close together.
                cancel: { Motion.animate { thread.cancelHeyLife(ask: ask.id) } }
            )
        default:
            return nil
        }
    }

    private var pendantNotice: PendantNotice? {
        guard door.topField == nil else { return nil }
        if let ask = thread.heyLifeBubble, case .ended(let end) = ask.phase {
            let shown = HeyLifePresentation(ask)
            let (tone, title, subtitle): (PendantNotice.Tone, String, String) =
                switch end {
                case .uploadFailed:
                    (.warning, "Pendant couldn’t send yet", "It will try again automatically.")
                case .offline:
                    (.info, "You’re offline", "Life will hear your pendant when you’re back.")
                case .macNotAnswering:
                    hostUpdates.isUpdatingComputer
                        ? (.info, "Your computer is updating", "Life will hear your pendant once it’s back.")
                        : (.warning, "Your computer isn’t answering", "Life will hear your pendant once it’s back.")
                case .unknownPhone:
                    (.warning, "Your computer doesn’t know this \(DestinationCopy.phone)", "Open Life.")
                case .pendantDropped:
                    (.warning, "Pendant disconnected", "Life will hear your request once it syncs.")
                case .liveLost:
                    (.info, "Live listening stopped", "Life will hear your request once it syncs.")
                case .transcriptionOff:
                    (.warning, "Transcription is off", "Turn it on so Life can hear your pendant.")
                case .wakeRefused:
                    (.warning, "Hey Life is turned off", "Enable Hey Life in Settings to use wake words.")
                case .noNews:
                    (.info, "Pendant didn’t catch a request", "Say Hey Life again if you still want it.")
                case .spokenCancelled:
                    (.info, "Hey Life heard, cancelled", "You called it off, so Life did nothing.")
                }
            return PendantNotice(
                id: ask.id,
                tone: tone,
                title: title,
                subtitle: subtitle,
                actionLabel: shown.action?.label,
                action: shown.action != nil ? { openAppURL(shown.link, isInApp: true) } : nil,
                dismiss: { thread.cancelHeyLife(ask: ask.id) }
            )
        }
        if let noticeID = voiceRefusalNoticeID {
            return PendantNotice(
                id: noticeID,
                tone: .info,
                title: "Life didn’t recognize your voice",
                subtitle: "Say Hey Life to try again.",
                actionLabel: nil,
                action: nil,
                dismiss: { voiceRefusalNoticeID = nil }
            )
        }
        return nil
    }

    private func reconcileVoiceRefusalNotice() {
        let entries = thread.entries
        let refusals = entries.filter {
            $0.words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                && OwnerVoiceRecovery.isSpokenVoiceRefusal(
                    isFailed: $0.phase == .failed,
                    hasAnswer: $0.answer != nil,
                    hasTurn: $0.spoken?.turn != nil,
                    failure: $0.failure)
                // The notice says his voice wasn't recognized: only where Life said exactly that.
                && $0.failure == OwnerVoiceRecovery.refusalMessage
        }
        if seenUnverifiedRefusalIDs == nil {
            guard !entries.isEmpty else { return }
            seenUnverifiedRefusalIDs = Set(refusals.map(\.id))
            voiceRefusalBaselineAt = entries.map(\.at).max()
            return
        }
        var seen = seenUnverifiedRefusalIDs ?? []
        let baseline = voiceRefusalBaselineAt ?? .distantPast
        var newestRefusal: UUID?
        for entry in refusals where !seen.contains(entry.id) {
            seen.insert(entry.id)
            if entry.at > baseline {
                newestRefusal = entry.id
            }
        }
        seenUnverifiedRefusalIDs = seen
        if let newestRefusal {
            voiceRefusalNoticeID = newestRefusal
        } else if let last = entries.last, !refusals.contains(where: { $0.id == last.id }) {
            // A real new ask or reply clears any previous voice-not-recognized composer notice.
            voiceRefusalNoticeID = nil
        }
    }

    /// Puts `words` in the field to send or change, and focuses it.
    private func fillAsk(_ words: String) {
        // Asked from a page without the field (a chat over search): it is on the thread.
        if !door.hasLifeComposer { door.closeOverlays() }
        text = words
        isAsking = true
    }

    private func replyToAnswer(
        _ entry: ThreadEntry, with picture: (@MainActor () async throws -> AskAttachment)?
    ) async {
        if let picture {
            // It is made after his tap: an earlier pairing's never goes to the new computer.
            let (pairing, target) = (cards.pairing, life.pairedLife)
            do {
                let photo = try await picture()
                guard pairing == cards.pairing else { return }
                attachments.append(photo)
                life.upload(photo, for: target, isChat: false, chat: nil)
            } catch {
                toasts.post(.noPicture(error), about: .notice("visualPicture"), stay: .seconds(5))
                return
            }
        }
        let words = AnswerPart.plainText(of: AnswerPart.parts(of: entry.answer ?? "")).split(
            whereSeparator: \.isWhitespace
        )
        .joined(separator: " ")
        Motion.animate {
            thread.replyTarget = .init(entry: entry, quote: words.isEmpty ? "Life’s answer" : words)
        }
        // His pendant holds the field: the bar shows once it lets go, and the keyboard would rise over nothing.
        if !isFieldHeldByPendant { isAsking = true }
    }

    private func answerInOwnWords(_ entry: ThreadEntry, _ question: Int) {
        Motion.animate {
            thread.replyTarget = .init(
                entry: entry,
                quote: thread.questionText(question, in: entry).map { AnswerPart.plainText(of: [.markdown($0)]) }
                    ?? "Life’s question",
                question: question)
        }
        if !isFieldHeldByPendant { isAsking = true }
    }

    private func dismissKeyboard() {
        isAsking = false
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    /// Single owner for Life's shared composer state across push, pop, replace and loading-to-resolved transitions.
    /// Lives on `RootView` (never gated on `isTopLayer` inside an individual `AskField`) so opening or closing a
    /// pushed page always clears draft text, attachments/uploads and active or writing dictation exactly once. A
    /// dictation begun in the thread goes on instead, its words and files held for the way back.
    private func handleComposerOwnerChange(from old: ComposerOwner, to new: ComposerOwner) {
        if old == .thread, new != .thread, dictations.isThreadKept {
            dictations.held = .init(text: text, attachments: attachments)
            (text, attachments) = ("", [])
            return
        }
        let dictationRun = dictationRun(of: old)
        if old.disarmsPendingSend(into: new) {
            dictationRun.dictation.disarmSend()
        }
        let continues = old.continuesComposer(into: new)
        if new == .thread, let held = dictations.held {
            if continues {
                // The thread has a dictation of its own: the page's words join it there once written.
                dictationRun.dictation.pause()
            } else {
                attachments.forEach { life.uploads.remove($0.upload) }
                dictationRun.suspend(clearProblem: true)
            }
            text = [held.text, continues ? text : ""].filter { !$0.isEmpty }.joined(separator: " ")
            attachments = held.attachments + (continues ? attachments : [])
            dictations.held = nil
            return
        }
        guard !continues else { return }
        let hadState =
            activeDraftEdit != nil || !text.isEmpty || !attachments.isEmpty
            || dictationRun.dictation.phase != .rest
        if activeDraftEdit == nil, !text.isEmpty { text = "" }
        if !attachments.isEmpty {
            attachments.forEach { life.uploads.remove($0.upload) }
            attachments = []
        }
        if hadState {
            dictationRun.suspend(clearProblem: true)
        }
    }

    /// The words of a dictation whose field he left, into the thread's, or sent when he had tapped Send. A dictation
    /// for a draft or a page waits for that field (`Dictating`).
    private func landAside(_ landed: Dictation.Landed?, of run: FieldDictationRun) {
        let thread = ComposerOwner.thread.recoveryTargetKey
        guard let landed, door.isRootVisible(.life) == false || run !== dictationRun,
            run === dictations.page ? fieldOwner == .thread : run.dictation.recoveryTarget == thread
        else { return }
        let words = Binding(
            get: { dictations.held?.text ?? text },
            set: { if dictations.held == nil { text = $0 } else { dictations.held?.text = $0 } })
        var isSent = false
        let hasLanded = run.land(landed, in: words, target: .composer, destination: thread) {
            words.wrappedValue = $0
            isSent = sendAside($0, of: run)
        }
        if hasLanded, run === dictations.thread, isAwayFromLife {
            dictations.ending = isSent ? .sent : landed.isSendAsked ? .notSent : .kept
        }
    }

    /// Sends the thread's words from wherever he is. What a tap would have to look at first stays in the field.
    private func sendAside(_ words: String, of run: FieldDictationRun) -> Bool {
        let picked = dictations.held?.attachments ?? attachments
        let files = picked.compactMap(\.sent)
        guard files.count == picked.count, !hostMove.isMoving, thread.replyTarget == nil, thread.changedReminder == nil,
            thread.ask(words, files: files, screen: screenInFront, input: .dictated) != nil
        else { return false }
        run.clearDictated()
        if dictations.held == nil { (text, attachments) = ("", []) } else { dictations.held = .init() }
        return true
    }

    private var isAwayFromLife: Bool { !door.isRootVisible(.life) }

    /// Back to the thread on Life, nothing open over it.
    private func toThread(animated: Bool = true) {
        door.closeAll(in: .life, animated: animated)
    }

    private func proveWebAddress() {
        Task { await life.proveWebAddress() }
    }

    /// Sends pending draft hand-backs, queued card answers, and offline typed asks once Life is reachable again.
    private func flushOnReconnect() async {
        Task { [life] in await life.sendLiveActivityTokens() }
        await life.flushQueued()
        await thread.sendWaiting(screen: screenInFront)
    }

    /// Opens any `life:` ref in its full-screen view (Matter, Person profile, or Ask). External deep links pass
    /// `replaceAll: true` so any open modal or stale overlay clears immediately with zero flash of the chat thread.
    private func open(
        _ ref: String, name: String? = nil, origin: String? = nil, client: String? = nil, kind: String? = nil,
        replaceAll: Bool = false
    ) {
        dismissKeyboard()
        if let request = cards.ask(ref)?.requestForOwner, request.isBrokenSetup {
            if replaceAll { toThread(animated: false) }
            door.openFix(of: request, zoom: .system)
            return
        }
        let destination: OutsideThread
        switch LifeRefPage.forLink(ref, kind: kind, hasHeldAsk: cards.ask(ref) != nil) {
        case .artifact:
            guard let parsed = ArtifactRef(parsing: ref) else { return }
            if replaceAll {
                door.replace(with: .artifact(ArtifactPresentation(ref: parsed, title: name)))
            } else {
                door.open(.artifact(ArtifactPresentation(ref: parsed, title: name)), zoom: .system)
            }
            return
        case .matter:
            destination = .matter(
                MatterPresentation(
                    matterId: ref, title: name,
                    origin: origin ?? life.pairedOrigin?.absoluteString,
                    client: client ?? life.pairedClientID,
                    pairing: cards.pairing))
        case .profile:
            destination = .profile(
                ProfilePresentation(
                    ref: LifeRefPage.profileRef(of: ref), name: name, origin: origin, client: client))
        case .voices:
            destination = .ask(.voices())
        case .ask:
            if cards.ask(ref)?.requestForOwner?.group == .voice {
                destination = .ask(.voices(selectedRef: ref))
            } else {
                destination = .ask(.ref(ref, origin: origin, client: client))
            }
        case .evidence:
            // A message opens on its chat page where there may be one (never under onboarding, which draws no tab bar).
            if !showsDedicatedOnboarding, let message = MessageRef(ref), messaging.hasChatPage(for: message) {
                destination = .draftLanding(.init(subject: .message(message), life: origin, client: client))
            } else {
                destination = .ask(.evidence(ref, origin: origin, client: client))
            }
        case .chat:
            // Onboarding draws no tab bar and keeps Life the tab (spec §10.1): the link opens nothing under it.
            guard !showsDedicatedOnboarding, let target = ChatPageTarget(ref) else { return }
            destination = .chatPage(ChatPagePresentation(target: target, name: name))
        }
        if replaceAll { door.replace(with: destination) } else { door.open(destination, zoom: .system) }
    }

    /// Opens a top-level destination named by a `life://open?screen=<screen>` deep link directly with zero flash.
    private func openScreen(_ screen: ScreenLink, isInApp: Bool = false) {
        dismissKeyboard()
        // Tapped in the app, it opens over where he is, and Back returns there.
        func show(_ page: OutsideThread) {
            if isInApp { door.open(page, zoom: .system) } else { door.replace(with: page) }
        }
        switch screen {
        case .thread:
            toThread(animated: false)
            thread.scroll.go(.bottom)
        case .share: showShare()
        case .talk:
            // Onboarding has no field; a draft being edited or a name being typed keeps its own.
            guard !showsDedicatedOnboarding, cards.draftEdit() == nil, cards.naming == nil else { return }
            toThread(animated: false)
            thread.scroll.go(.bottom)
            startsTalking = isInApp
        case .pendant:
            show(.pendant)
        case .pendantPair:
            guard !showsDedicatedOnboarding else { return }
            show(.pendant)
            // Pairing starts as it opens: a link from another app or a web page stops one tap before.
            if isInApp { door.open(.pendantPair, zoom: .system) }
        case .pendantLight:
            guard !showsDedicatedOnboarding else { return }
            show(.pendant)
            door.open(.pendantLightGuide, zoom: .system)
        case .voices:
            show(.ask(.voices()))
        case .agentWork:
            guard !showsDedicatedOnboarding else { return }
            toThread(animated: false)
            // Out of reach, the desktop hides the pill behind its own notice: it never opens later by itself.
            isSessionPillExpanded = isSessionPillVisible
        case .computerScreen:
            guard !showsDedicatedOnboarding else { return }
            // His hands are on the computer as it opens: a link from outside stops at the page with its button.
            show(isInApp ? .computerScreen() : .settings(.setting(SettingsArea.computer.rawValue)))
        case .messaging:
            // Onboarding draws no tab bar and keeps Life the tab (spec §10.1): the link opens nothing under it.
            guard !showsDedicatedOnboarding else { return }
            door.closeAll(in: .messaging, animated: false)
        case .settings(nil):
            show(.settings(nil))
        case .settings(let key?):
            door.replace(with: .settings(SettingsPlace(key)))
        case .entry(let id):
            // A "Hey Life" ask's answer or end, as a tapped thread notification opens it.
            toThread(animated: false)
            thread.focusExchange(entryId: id, calendar: Calendar.current)
            readForTap(entryId: id)
        }
    }

    /// Something shared from another app waits: the main chat comes forward, where its field takes it
    /// (`AskField.takeShares`). A draft being edited or a name being typed keeps its page, on whichever tab and under
    /// whatever page it is, and the share waits for it.
    private func showShare() {
        guard !showsDedicatedOnboarding, !door.isTopLayer(nil, in: .life),
            !SharedInbox(folder: AppGroup.shares).waiting().isEmpty
        else { return }
        guard cards.draftEdit() == nil, cards.naming == nil else {
            toasts.post(
                Toast(mark: .clip, title: "What you shared waits in the Life chat"), about: .notice("share"),
                stay: .seconds(5))
            return
        }
        toThread(animated: false)
        thread.scroll.go(.bottom)
    }

    /// ✕ over the field: the message is as it was; others he changed are saved, or, while they can't be, he goes to the
    /// first of them.
    private func cancelDraftEdit() {
        guard cards.draftEdit()?.isByHand == true else {
            cards.cancelDraftEdit()
            return
        }
        cards.undoDraftBubble()
        guard let left = cards.captureDraftEditSubmission(), let first = left.changed.first else { return }
        if left.isComplete, !life.isOutOfReach, !life.state(of: .answer(ref: left.edit.ref)).isRunning {
            life.saveDraftEdit(left)
        } else {
            cards.editDraftBubble(first)
        }
    }

    private func send(_ words: String, owner: ComposerOwner, edit: DraftEdit?, input: MainSessionRequest.Input? = nil) {
        guard owner == fieldOwner, edit == activeDraftEdit else { return }
        // Answering a card option that needs words (or "Something else") in the shared composer: goes directly through
        // `answerTapped` with the exact card version seen, never to `ask_life` or a person.
        if let edit, case .answeringCard(let option, _) = edit.kind {
            let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, !life.state(of: .answer(ref: edit.ref)).isRunning else { return }
            guard let ask = cards.askOnAMatter(edit.ref), ask.isAnswerable,
                let card = ask.requestForOwner, card.cardVersion == edit.cardVersion
            else {
                cards.setAsideDraftEdit(edit.ref)
                return
            }
            let request = AnswerRequest(
                ref: edit.ref, options: option.map { [$0] } ?? [], note: trimmed, cardVersion: edit.cardVersion)
            // Dictation can send directly without first updating the field.
            cards.setDraftEditWords(words)
            guard let submission = cards.captureDraftEditSubmission() else { return }
            let target = life.pairedLife
            Task {
                await life.answerTapped(request, on: card, for: target) { outcome in
                    if cards.settleCardAnswer(submission, request: request, as: outcome) { isAsking = false }
                }
            }
            return
        }
        // Hand-editing a draft in the same persistent field updates the draft and stays on the Ask; capture the
        // session and exact visible words at Send tap time so nothing entered after the tap is ever consumed or cleared.
        if edit != nil, let submission = cards.captureDraftEditSubmission() {
            guard submission.isComplete,
                !life.state(of: .answer(ref: submission.edit.ref)).isRunning
            else { return }
            life.saveDraftEdit(submission)
            return
        }
        // Wait until an opening Ask, Matter, or Profile overlay resolves before routing Send so words never leak into
        // the main chat or target a failed link.
        guard !isResolvingOverlay else { return }
        // His photos and files go once Life's Mac holds every one (Send is off until then); with files, words about a
        // matter go to Life, not its conversation (`LifeThread.tell`).
        let files = attachments.compactMap(\.sent)
        guard files.count == attachments.count else { return }
        // An open Ask, Matter, or Profile sends a normal turn about that item and returns to the main chat.
        let about = activeOverlayContext
        // Typing or speaking a name while on a voice card names that voice directly instead of leaving for the main chat.
        if files.isEmpty, let about, cards.ask(about.ref)?.requestForOwner?.group == .voice,
            let handler = life.voiceNameTypedHandler
        {
            text = ""
            isAsking = false
            let target = life.pairedLife
            Task { _ = await handler.handle(words, target) }
            return
        }
        let screen = Onboarding.screen(
            screenInFront, asking: onboarding.next,
            isQuestionShown: life.isPaired && isInterviewShown && door.lifePath.isEmpty && door.modals.isEmpty)
        // Words alone answer the question on the bar; with files, or once it closed, they are a reply like any.
        if about == nil, files.isEmpty, let target = thread.replyTarget, let question = target.question,
            thread.answerOpenQuestion(question, in: target.entry, with: words, screen: screen, input: input)
        {
            (thread.replyTarget, thread.changedReminder) = (nil, nil)
            text = ""
            isAsking = false
            return
        }
        // Clear the shared composer state before popping overlays so the main thread's composer underneath never
        // briefly flashes the overlay's text or races with AskField's owner-change reset during zoom-back.
        let sentFrom = takeComposerContext(on: screen)
        let sent =
            if let about {
                thread.tell(
                    about: .init(about.kind, ref: about.ref, title: about.title, line: about.line),
                    matter: about.matter, words, files: files, input: input)
            } else {
                thread.ask(words, files: files, screen: sentFrom, input: input)
            }
        guard sent != nil else { return }
        if about != nil {
            // Back on Life's chat root, to see the answer come.
            door.closeOverlays()
            door.closeAll(in: .life)
        } else if screen.tab == Onboarding.setupInterviewTab {
            onboarding.answer(.setupInterview, isLeft: false)
        }
    }

    /// Both Send and Queue need the reply or reminder that was visible before the field folded.
    private func takeComposerContext(on screen: MainSessionScreen) -> MainSessionScreen {
        let context = thread.replying(on: screen)
        (thread.replyTarget, thread.changedReminder) = (nil, nil)
        text = ""
        isAsking = false
        attachments = []
        return context
    }

    private func queueSend(_ words: String, input: MainSessionRequest.Input? = nil) {
        guard fieldOwner == .thread, activeDraftEdit == nil, thread.replyTarget?.question == nil else { return }
        let files = attachments.compactMap(\.sent)
        guard files.count == attachments.count else { return }
        let screen = Onboarding.screen(
            screenInFront, asking: onboarding.next,
            isQuestionShown: life.isPaired && isInterviewShown && door.lifePath.isEmpty && door.modals.isEmpty)
        let sentFrom = takeComposerContext(on: screen)
        Motion.animate(Motion.turn) {
            _ = thread.queueAsk(words, files: files, screen: sentFrom, input: input)
        }
    }

    /// No vertical bar on the side: Life's compact tabs under the field, on every width (owner, 18 Dec 2026).
    private var isTabBarAtBottom: Bool { sideBar == nil }
    private var phoneLayout: PhoneLayout { Self.shellLayout(width: sizeClass, rail: sideBar) }
    private var areCompactTabsShown: Bool {
        chatInteraction != .reviewing
            && door.tabsShown(
                isTabBarAtBottom: isTabBarAtBottom, isKeyboardUp: isKeyboardUp, isFieldFocused: isFocusedWithoutKeyboard
            ) == .compact
    }
    /// Hidden where Life's compact tabs stand in for it (read on each tab's content, not on the tab view).
    private var systemTabBar: Visibility { isTabBarAtBottom || chatInteraction == .reviewing ? .hidden : .automatic }

    private static let lifeScope = "life"

    private func observeHardwareKeyboard() async {
        guard scenePhase == .active else { return }
        isFocusedWithoutKeyboard = false
        // ponytail: a fixed wait for the keyboard's notice; read GCKeyboard if it misfires.
        guard isComposerFocused else { return }
        do {
            try await Task.sleep(for: .milliseconds(300))
        } catch {
            return
        }
        guard scenePhase == .active, !isKeyboardUp else { return }
        isFocusedWithoutKeyboard = true
    }

    private func reconnected() { Task { await flushOnReconnect() } }

    private func refreshItems() { Task { await life.refreshItems() } }

    /// Opens the pairing scanner directly (zero Settings hunt, zero unpairing) when moving to a new computer.
    private func openHostMoveScanner(autoScan: Bool) {
        dismissKeyboard()
        life.autoStartPairingScanner = autoScan
        door.open(.settings(.phone(.pair)), zoom: .system)
    }

    private func wireForegroundNotifier() {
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

    private func handleNotificationRoute(_ route: NotificationRoute) {
        if case .chatMessagesRemoved = route {} else { onboarding.isAgain = false }
        dismissKeyboard()
        switch route {
        case let .requestForOwner(pushId, card, origin, client, name):
            if card == nil {
                let draft = DraftLandingPresentation.Subject.draft(pushId: pushId, name: name)
                door.replace(with: .draftLanding(.init(subject: draft, life: origin, client: client)))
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
                door.replace(with: .computerScreen(screen))
            } else {
                door.replace(with: .ask(.notification(pushId: pushId, kept: card, origin: origin, client: client)))
            }
        case let .chatMessage(pushId, chatRef, origin, client):
            Task {
                if let resolved = await life.resolveNotifiedChat(
                    pushId: pushId, chatRef: chatRef, origin: origin, client: client)
                {
                    door.replace(with: .chatPage(ChatPagePresentation(target: .chat(resolved))))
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
            door.replace(with: .pendant)
        case .hostUpdate:
            door.replace(with: .settingsPage(.updates))
        case .hostMove:
            if let paired = life.pairedLife {
                hostMove.markMoving(for: paired.target)
            }
            openHostMoveScanner(autoScan: true)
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

    private func threadLiveVoice(isNaming: Bool, isEditingDraft: Bool) -> ComposerLiveVoice? {
        guard fieldOwner == .thread, !isNaming, !isEditingDraft, life.liveVoiceInfo != nil else { return nil }
        return ComposerLiveVoice(
            isAvailable: true,
            isActive: talk.isOpen,
            start: { startLiveVoice(greets: false) }
        )
    }

    private func startLiveVoice(greets: Bool) {
        life.startLiveVoice(greets: greets, library: library) { from, to in
            await sync.perform(.playbackQuiet(from: from, to: to))
        }
    }

    /// He asked Life to talk, in thread entry `entry`: only with the app in front, where iOS lets it open the microphone.
    private func startLiveVoice(askedIn entry: Int) {
        guard UIApplication.shared.applicationState == .active, life.liveVoiceInfo != nil,
            life.takeLiveVoiceAsk(entry)
        else { return }
        startLiveVoice(greets: true)
    }

    private func readForTap(pushId: String? = nil, entryId: Int? = nil) {
        Task {
            if let ask = await life.readForTap(pushId: pushId, entryId: entryId, calendar: Calendar.current) {
                startLiveVoice(askedIn: ask)
            }
        }
    }

    private func cardPushed() {
        Task {
            async let asks: Void = life.refreshItems()
            async let badge: Void = messaging.cardPushed()
            _ = await (asks, badge)
        }
    }

    private func answerLanded() {
        suggestionFollowUpTask?.cancel()
        suggestionFollowUpTask = Task {
            async let design: Void = life.refreshDesignCatalog()
            async let asks: Void = life.refreshItems()
            // An answer may have handed work on: a worker's turn starts, and the session pill shows it.
            async let work: Void = life.refreshAgentWork()
            _ = await (design, asks, work)
            // T3 samples prompt suggestions asynchronously after turn completion (5 s server bound).
            for delay in Self.promptSuggestionRecheckDelays {
                guard !Task.isCancelled, thread.offeredPromptSuggestion == nil, !thread.isWorking, text.isEmpty else {
                    return
                }
                do { try await Task.sleep(for: delay) } catch { return }
                guard !Task.isCancelled, thread.offeredPromptSuggestion == nil, !thread.isWorking, text.isEmpty else {
                    return
                }
                await life.refreshItems()
            }
        }
    }

    /// Handles a `life://` URL from `.onOpenURL`, pasted links or E2E launch arguments. `isInApp`: he tapped it in the
    /// app, so a place in Settings opens over where he is, and back returns there.
    private func openAppURL(_ url: URL, isInApp: Bool = false) {
        let offer: PairOffer? = PairOffer(link: url)
        if offer == nil, url.scheme == "life", url.host() == "pair", let refusal = PairOffer.pairingRefusal {
            toasts.post(Toast(mark: .mac, title: refusal), about: .notice("phonePairing"), stay: .seconds(5))
            return
        }
        let isTalkTap = TalkToLifeIntent.isOpening
        TalkToLifeIntent.isOpening = false
        let action = LinkAction(url: url, isPairLink: offer != nil, isPairing: life.pairOffer?.phase == .pairing)
        // Something he asked for is behind setup opened again: it makes way.
        if case .ignore = action {} else { onboarding.isAgain = false }
        switch action {
        case .pair:
            guard let offer else { return }
            offer.isFirst = !life.isPaired
            dismissKeyboard()
            if life.isPaired, door.isPairingOverForward {
                life.pairOffer = offer
                return
            }
            toThread()
            life.pairOffer = offer
            if life.isPaired { door.open(.settings(.phone(.pair)), zoom: .system) }
        case let .open(ref, origin, client, kind):
            guard life.isPaired else { return }
            if !PairingStamp(life: origin, client: client).isMismatched(life.pairedLife) {
                open(ref, origin: origin, client: client, kind: kind, replaceAll: true)
            }
        case let .screen(screen):
            guard life.isPaired else { return }
            if isInApp, !showsDedicatedOnboarding, door.modals.isEmpty, case .settings(let key?) = screen {
                door.openPage(SettingsPlace(key), in: settings.value, zoom: .system)
            } else {
                openScreen(screen, isInApp: isInApp || (isTalkTap && screen == .talk))
            }
        case .ignore: break
        }
    }

}

extension EnvironmentValues {
    @Entry var phoneLayout: PhoneLayout = .phone
    @Entry var softwareKeyboardUp = false

    var systemRailEdge: HorizontalEdge? {
        if #available(iOS 27.1, *) { return toolbarVerticalEdge }
        return nil
    }
}

/// The one button floating over the thread's foot: to Life's words he hasn't read, above or below him, else down to the
/// newest. Isolated so crossing a scroll threshold never invalidates `RootView.body`.
private struct ThreadJumpButton: View {
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeThread.self) private var thread

    var body: some View {
        let isAbove = thread.unreadAbove != nil
        // What comes in while he is near the end is read as it comes: only from far up does it wait below him.
        let unread = thread.unreadAbove ?? (thread.showsScrollToBottom ? thread.unreadBelow : nil)
        let isShown = door.selectedTab == .life && (unread != nil || thread.showsScrollToBottom)
        let isFaded = thread.hidesFloatingPills
        GlassEffectContainer {
            if isShown {
                NewMessagesPill(waiting: unread.map { .unread($0.count, isAbove: isAbove) } ?? .nothing) {
                    Haptics.play(.selection)
                    thread.scroll.go(unread.map { .unread($0.first) } ?? .bottom)
                }
                .padding(.bottom, Metrics.Spacing.xs)
                .appears(AnyTransition(GlassTravel(edge: .bottom)))
            }
        }
        .opacity(isFaded ? 0 : 1)
        .allowsHitTesting(!isFaded)
        .accessibilityHidden(isFaded)
        .motion(Motion.toast, value: isFaded)
        .motion(Motion.toast, value: isShown)
        .motion(Motion.toast, value: unread)
    }
}

extension View {
    /// Notes on the thread that he opened `screen`: a phone change, sent with his next words.
    func notesOpening(_ screen: PhoneChange.Value) -> some View { modifier(OpeningNote(screen: screen)) }
}

private struct OpeningNote: ViewModifier {
    /// None in a preview.
    @Environment(LifeThread.self) private var thread: LifeThread?
    let screen: PhoneChange.Value

    func body(content: Content) -> some View { content.onAppear { thread?.note(.opened, screen) } }
}

/// What Messaging's loops follow: window visibility, focus and tab.
private struct MessagingFront: Equatable {
    let visibility: LiveReadVisibility
    let tab: AppTab
}

/// Reads the Pendant's status here, not in `RootView.body`: it changes about once a second, and only this redraws.
private struct PairingReports: ViewModifier {
    @Environment(CaptureStore.self) private var capture
    @Environment(OnboardingStore.self) private var onboarding

    func body(content: Content) -> some View {
        content
            .onChange(of: capture.shown.connection) { onboarding.reporter.connection(capture.shown.connection) }
            .onChange(of: capture.shown.firmwareRevision) {
                onboarding.reporter.firmware(capture.shown.firmwareRevision)
            }
            .onChange(of: capture.lastCaughtUp) { onboarding.reporter.caughtUp() }
    }
}

/// Observe sends and replies here so each thread revision doesn't rebuild both hosted tabs.
private struct ThreadObserver: ViewModifier {
    let thread: LifeThread
    let life: LifeStore
    @Binding var attachments: [AskAttachment]
    @Environment(\.scenePhase) private var scenePhase
    let onAnswer: () -> Void
    let onEntriesChanged: () -> Void
    let onBubbleChanged: () -> Void

    /// The files the phone may keep a copy of: his thread's, and the tray's.
    private var keptFileIDs: Set<String> {
        thread.shownFileIDs.union(attachments.compactMap(\.sent?.id))
    }

    func body(content: Content) -> some View {
        content
            .onChange(of: thread.latestLandedAnswer) { onAnswer() }
            .onChange(of: thread.entries.map(\.id), initial: true) { onEntriesChanged() }
            .onChange(of: thread.heyLifeBubble?.id) { onBubbleChanged() }
            .onChange(of: keptFileIDs, initial: true) { _, ids in life.dropFiles(except: ids) }
            .haptic(.impact(weight: .light), trigger: thread.asksSent) { _, _ in scenePhase == .active }
    }
}

/// What the root hands every page under it as closures, each made once. Made again by each of the root's draws, no two are
/// equal, and all of every mounted page takes them in anew at each change of tab.
@MainActor private final class RootLinks {
    private var draftFileOpening: DraftFileOpening?
    private var handle: (URL) -> OpenURLAction.Result = { _ in .systemAction }
    private lazy var opening = OpenURLAction { [weak self] in self?.handle($0) ?? .systemAction }

    /// What a tapped link does, by the root's latest `handle`.
    func openURL(_ handle: @escaping (URL) -> OpenURLAction.Result) -> OpenURLAction {
        self.handle = handle
        return opening
    }

    func draftFiles(_ make: () -> DraftFileOpening) -> DraftFileOpening {
        let made = draftFileOpening ?? make()
        draftFileOpening = made
        return made
    }
}
