import FieldDictation
import Glance
import LifeMessaging
import LifeReadState
import LifeNavigation
import LifeSettingsMeta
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

    struct OverlayContext {
        var kind = ThreadWireEntry.About.Kind.request
        /// How a closed card stands (`RequestThreadItem.replyLine`).
        var line: String?
        let ref: String
        let title: String
        let matter: String?
        let prompt: String
    }

    static let shortMatterPromptLimit: Int = 18
    static let promptSuggestionRecheckDelays: [Duration] = [.seconds(2), .seconds(4)]

    @Environment(SyncStore.self) var sync
    @AppStorage(Appearance.key) private var appearance = Appearance.auto
    @Environment(LifeStore.self) var life
    @Environment(ThreadRequests.self) var cards
    @Environment(MessagingStore.self) var messaging
    @Environment(HostUpdates.self) var hostUpdates
    @Environment(HostMoveState.self) var hostMove
    @Environment(PartyBook.self) var parties
    @Environment(Toasts.self) var toasts
    @Environment(LiveVoiceSession.self) var talk
    @Environment(ReadStore<PersonNow>.self) var person
    @Environment(ReadStore<Matter>.self) var matters
    @Environment(ReadStore<SettingsView>.self) var settings
    @Environment(LifeThread.self) var thread
    @Environment(ReadStore<DesignCatalog>.self) private var designs
    @Environment(OnboardingStore.self) var onboarding
    @Environment(CaptureStore.self) var capture
    @Environment(\.library) var library
    @Environment(\.scenePhase) var scenePhase
    @Environment(\.isEveryAppInstalled) var isEveryAppInstalled
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.dynamicTypeSize) var dynamicTypeSize
    /// What is open over the thread: only `OutsideThread`'s cases.
    @State var door = OutsideThreadDoor()
    @Namespace var pageZoom
    @State var links = RootLinks()
    /// The address tapped in a chat, while he picks its maps app.
    @State var addressToOpen: String?
    /// A password field on a page has focus (`SecretFieldFocused`): no Ask Life field.
    @State var isTypingSecret = false
    @State var text = ""
    /// Photos and files picked for his next ask (sent with it once Life takes files).
    @State var attachments: [AskAttachment] = []
    /// "Talk to Life" opened the app: the main field starts listening once, and takes it back.
    @State var startsTalking = false
    /// Life's thread's dictation and its pages' (never shared with chats).
    @State var dictations = LifeDictations()
    @FocusState var isAsking: Bool
    @State private var chatInteraction = ChatInteraction.defaultValue
    private var isComposerFocused: Bool { isAsking || chatInteraction == .typing }
    /// The software keyboard is up (the field's, the search's or a composer's): the compact tabs give it the room.
    @State var isKeyboardUp = false
    /// The field focused with no software keyboard come up for it (a hardware keyboard, dictation).
    @State private var isFocusedWithoutKeyboard = false
    /// The home indicator's room, the keyboard's never in it.
    @State private var homeIndicatorRoom: CGFloat = 0
    /// Whether the setup interview is asking for his words in the thread.
    @State var isInterviewShown = false
    /// Bounded post-answer refresh task waiting for T3's ephemeral prompt suggestion (2 s and 6 s).
    @State var suggestionFollowUpTask: Task<Void, Never>?
    /// Empty unverified spoken refusals already seen (seeded on first load so historical refusals never resurface).
    @State var seenUnverifiedRefusalIDs: Set<UUID>? = nil
    /// Timestamp watermark of the initial thread load so loading earlier history never resurfaces old refusals.
    @State var voiceRefusalBaselineAt: Date? = nil
    /// Latest newly-arrived unverified spoken refusal surfaced in the composer instead of a ghost thread row.
    @State var voiceRefusalNoticeID: UUID? = nil
    /// The native controls stay put while the navigation title can move with the scroll.
    @State private var settingsCenterY: CGFloat?
    /// Where the Life tab starts under the screen's top.
    @State private var lifeTabTop: CGFloat = 0
    /// Whether the main session pill is expanded in place.
    @State var isSessionPillExpanded = false
    /// Active setup-line notice, observed without mounting a zero-height top `safeAreaBar`.
    @State var setupLine: SetupLine?
    /// Mac sidebar width reported by `MacShell` so `ToastHost` centres over content.
    @State private var toastLeadingInset: CGFloat = 0

    /// Read before building either tab. A tab that has not appeared cannot override the current rail.
    @Environment(\.systemRailEdge) var sideBar

    var showsDedicatedOnboarding: Bool {
        !life.isPaired || life.pairOffer?.isFirst == true || onboarding.isAgain
            || (onboarding.record.showsFlow && !onboarding.isPutOff)
    }

    var visibility: LiveReadVisibility {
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
        .onChange(of: showsDedicatedOnboarding) { _, shown in
            if shown { dictations.stop() }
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
        .onAppear { configureOnAppear() }
        .modifier(RootLifecycle(root: self))
    }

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

    var isSessionPillVisible: Bool {
        door.isRootVisible(.life) && !showsDedicatedOnboarding && !(phoneLayout == .desktop && life.isOutOfReach)
    }

    /// What stands between the pill and the words resting under it: on the rail, as much as between the screen's top and
    /// the pill (the owner, 25 Dec 2026).
    private var roomUnderPill: CGFloat {
        sideBar == nil ? Metrics.Spacing.m : lifeTabTop + MainSessionPillHost.railTop
    }

    /// `lifeRoot` is the platform's (`Mac/`, `Phone/`), so the phone's view type never holds the desktop's tree.
    var lifeStack: some View {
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

    func sendAside(_ words: String, of run: FieldDictationRun) -> Bool {
        let picked = dictations.held?.attachments ?? attachments
        let files = picked.compactMap(\.sent)
        guard files.count == picked.count, !hostMove.isMoving, thread.replyTarget == nil, thread.changedReminder == nil,
            thread.ask(words, files: files, screen: screenInFront, input: .dictated) != nil
        else { return false }
        run.clearDictated()
        if dictations.held == nil { (text, attachments) = ("", []) } else { dictations.held = .init() }
        return true
    }

    var isAwayFromLife: Bool { !door.isRootVisible(.life) }

    /// Back to the thread on Life, nothing open over it.
    func toThread(animated: Bool = true) {
        door.closeAll(in: .life, animated: animated)
    }

    /// `replaceAll: true` so any open modal or stale overlay clears immediately with zero flash of the chat thread.
    func open(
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
    private var isTabBarAtBottom: Bool { sideBar == nil }
    var phoneLayout: PhoneLayout { Self.shellLayout(width: sizeClass, rail: sideBar) }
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

    func openAppURL(_ url: URL, isInApp: Bool = false) {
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

    func closeRootOverlays() {
        door.closeOverlays()
    }

    func openNotificationCard(pushId: String, card: RequestForOwner?, origin: String?, client: String?) {
        door.replace(with: .ask(.notification(pushId: pushId, kept: card, origin: origin, client: client)))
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
struct ThreadJumpButton: View {
    @Environment(OutsideThreadDoor.self) var door
    @Environment(LifeThread.self) var thread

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
