import Incidents
import LifeConnector
import SwiftUI
import UIKit

/// The whole app: a clean chat-first thread with a bottom input bar, top-left Settings button, top-right Pendant dot,
/// and native full-screen zoom views (`OutsideThread`) for Asks, Matters, and Profiles.
struct RootView: View {
    @Environment(SyncStore.self) private var sync
    @AppStorage(Appearance.key) private var appearance = Appearance.auto
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(CaptureStore.self) private var capture
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.verticalSizeClass) private var heightClass
    /// What is open over the thread: only `OutsideThread`'s cases.
    @State private var door = OutsideThreadDoor()
    /// Shared source-frame registry connecting chat link rows with in-chat zoom overlays.
    @State private var zoomSources = ZoomSourceRegistry()
    /// Shared namespace for native Liquid Glass morphing between the single Pendant button and Back button.
    @Namespace private var navGlass
    /// A phrase is shown to someone (`PhraseShown`): the field and the top controls fade.
    @State private var isPhraseShown = false
    @State private var text = ""
    /// Photos and files picked for his next ask (sent with it once Life takes files).
    @State private var attachments: [AskAttachment] = []
    @State private var isSpeaking = false
    @FocusState private var isAsking: Bool
    /// Whether the setup interview is asking for his words in the thread.
    @State private var isInterviewShown = false

    /// The system bar stands on this side (the iPhone Duo folded, or unfolded on its side): the buttons go in it.
    @State private var sideBar: HorizontalEdge?
    /// Send-to-bubble launch motion shared between the input pill and the thread.
    @State private var sendFlight = SendFlight()
    #if DEV_VARIANT
        @State private var devVariants = DevVariantStore()
    #endif

    private var thread: LifeThread { life.thread }
    /// What he sees now, as refs only: the thread and what is open on it.
    /// The edge's look, and the state the halo settings show while open.
    private let aura = AuraPreview.shared
    private var edge: EdgeState {
        life.isOutOfReach ? .still : thread.isWorking ? .working : isSpeaking ? .speaking : .rest
    }

    private var halo: EdgeView {
        EdgeView(state: aura.state ?? edge, aura: aura.shown, landedAnswer: thread.latestLandedAnswer)
    }

    private var isDevReplayingOnboarding: Bool {
        #if DEV_VARIANT
            devVariants.isReplayingOnboarding
        #else
            false
        #endif
    }

    private var splashReplayToken: Int {
        #if DEV_VARIANT
            devVariants.splashReplayToken
        #else
            0
        #endif
    }

    private var showsDedicatedOnboarding: Bool {
        isDevReplayingOnboarding || !life.isPaired || life.pairOffer?.isFirst == true || onboarding.shouldShowFlow
    }

    var body: some View {
        ZStack {
            if showsDedicatedOnboarding {
                OnboardingFlowView(isDevReplay: isDevReplayingOnboarding) {
                    Motion.animate(Motion.onboardingStep) {
                        #if DEV_VARIANT
                            devVariants.isReplayingOnboarding = false
                        #endif
                    }
                }
                .id(splashReplayToken)
                .transition(.opacity)
            } else {
                NavigationStack {
                    ZStack {
                        Palette.bg.ignoresSafeArea()
                        ThreadView(thread: thread, isInterviewShown: $isInterviewShown)
                            .id(life.parties.generation.current)
                            .environment(\.isTopLayer, door.shown.isEmpty)
                            .environment(\.isInThread, true)

                        InChatOverlayStack(door: door)
                    }
                    .safeAreaBar(edge: .top, spacing: 0) { topControls }
                    .safeAreaBar(edge: .bottom, spacing: 0) { askField }
                    .environment(\.hasTrailingSideBar, sideBar == .trailing)
                    .environment(\.fillAsk, FillAsk(fill: fillAsk))
                    .selectionMenu { words in
                        [
                            UIAction(title: "Ask Life about this") { _ in
                                fillAsk("> " + words.replacingOccurrences(of: "\n", with: "\n> ") + "\n\n")
                            }
                        ]
                    }
                    .modifier(SideBarReader(edge: $sideBar))
                    .toolbar(hasControlsInSystemBar ? .visible : .hidden, for: .navigationBar)
                    .toolbar {
                        if hasControlsInSystemBar { rightControls.prefersVerticalRail() }
                    }
                }
                .transition(.opacity)
            }

            LaunchSplashOverlay(replayToken: splashReplayToken)
        }
        .motion(Motion.onboardingStep, value: showsDedicatedOnboarding)
        .onPreferenceChange(PhraseShown.self) { shown in Motion.animate { isPhraseShown = shown } }
        // Never keep the keyboard open when presenting a new sheet or full-screen Ask/Matter/Profile view.
        .onChange(of: door.shown.count) { old, new in
            if new > old { dismissKeyboard() }
        }
        // Sync draft hand-edit mode into the single persistent AskField.
        .onChange(of: life.asks.draftEdit) { old, edit in
            if let edit {
                text = edit.originalText
                isAsking = true
            } else if old != nil {
                text = ""
                isAsking = false
            }
        }
        .onChange(of: door.overlays.map(\.id)) {
            // Any screen opened or closed ends naming: the field never answers an ask he no longer sees.
            life.asks.naming = nil
            guard let edit = life.asks.draftEdit else { return }
            if case .ask(let presentation) = door.topOverlay {
                let topRef: String? =
                    switch presentation.kind {
                    case .ref(let id, _, _), .evidence(let id, _, _): id
                    default: life.asks.openedAsk(for: presentation.id) ?? life.asks.openedAskRef
                    }
                if topRef == edit.ref { return }
            }
            life.asks.cancelDraftEdit()
        }
        // The ring is round the whole screen; a sheet covers it. Off until he turns it on.
        .overlay { if aura.isOn { halo } }
        .environment(\.designCatalog, life.designCatalog)
        .environment(\.sendFlight, sendFlight)
        #if DEV_VARIANT
            .environment(devVariants)
        #endif
        .outsideThreadDoor(door, zoomSources: zoomSources)
        .onChange(of: thread.latestLandedAnswer) {
            Task { await life.refreshDesignCatalog() }
        }
        .environment(\.windowSizeClass, sizeClass)
        .preferredColorScheme(appearance.scheme)
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            dismissKeyboard()
            sync.becameActive()
            await life.refreshOnForeground()
            await flushOnReconnect()
            await thread.keepWarm()
        }
        // A new card's push reads the asks again; a tapped notification opens the full-screen Ask directly with zero
        // flash of chat and zero keyboard autofocus.
        .onChange(of: capture.cardPushes) { Task { await life.refreshItems() } }
        .onChange(of: keptFileIDs, initial: true) { _, ids in life.dropFiles(except: ids) }
        // Another pairing (even at the same URL): unsent words, attachments, open overlays, and confirmations belong to
        // the last one.
        .onChange(of: life.asks.pairing) {
            text = ""
            isAsking = false
            attachments = []
            dismissKeyboard()
            door.closeAll(animated: false)
        }
        .onChange(of: capture.routeToOpen, initial: true) {
            guard let route = capture.routeToOpen else { return }
            capture.routeToOpen = nil
            dismissKeyboard()
            if case .card(let pushId, let card, let origin, let client) = route {
                door.closeAll(animated: false)
                door.open(
                    .ask(.notification(pushId: pushId, kept: card, origin: origin, client: client)), animated: false)
            } else if case .appointment(_, let kept, let origin, let client) = route,
                CardNotification.isOf(
                    life: origin, client: client, pairedWith: life.pairedOrigin, clientID: life.pairedClientID),
                let url = kept.flatMap({ try? Appointment.parsed($0) })?.calendarURL()
            {
                UIApplication.shared.open(url)
            } else if case .pendant = route {
                door.closeAll(animated: false)
                door.open(.pendant)
            } else {
                toThread()
                thread.scroll.go(.follow(nil))
                Task { await life.readForTap() }
            }
        }
        .onChange(of: life.hasPath) {
            if life.hasPath, scenePhase == .active, life.isOutOfReach { Task { await life.refreshItems() } }
        }
        .onChange(of: life.isOutOfReach) { if !life.isOutOfReach { Task { await flushOnReconnect() } } }
        // `life://pair?...` opens Pair inside Settings when already paired, else first-run onboarding;
        // `life://open?ref=...` opens the matching full-screen Ask, Matter, or Profile view.
        .onOpenURL { url in
            let offer = PairOffer(link: url)
            switch LinkAction(url: url, isPairLink: offer != nil, isPairing: life.pairOffer?.phase == .pairing) {
            case .pair:
                guard let offer else { return }
                offer.isFirst = !life.isPaired
                dismissKeyboard()
                toThread()
                life.pairOffer = offer
                if life.isPaired { door.open(.settings(.pair)) }
            case .open(let ref, let origin, let client, let kind):
                let isAllowed =
                    if origin != nil || client != nil {
                        CardNotification.isOf(
                            life: origin, client: client, pairedWith: life.pairedOrigin, clientID: life.pairedClientID)
                    } else {
                        true
                    }
                if isAllowed {
                    open(ref, origin: origin, client: client, kind: kind)
                }
            case .ignore: break
            }
        }
        // A `life:` link in Life's words (`life-open:`, made by `[Inline].styled`) opens its full-screen view.
        .environment(
            \.openURL,
            OpenURLAction { url in
                guard let ref = URL.lifeRef(url) else { return .systemAction }
                let activeAskRef: String? =
                    if case .ask(let presentation) = door.topOverlay {
                        life.asks.openedAsk(for: presentation.id)
                    } else {
                        nil
                    }
                let kind = activeAskRef.flatMap { life.asks.ask($0)?.check?.linkKind(for: ref) }
                open(ref, name: URL.lifeName(url), kind: kind)
                return .handled
            }
        )
        .font(.body15)
        .tint(Palette.fg)
    }

    @ViewBuilder private var topControls: some View {
        if !hasControlsInSystemBar && !isPhraseShown { buttons }
    }

    private struct OverlayContext {
        let ref: String
        let title: String
        let matter: String?
        let prompt: String
    }

    private var activeOverlayContext: OverlayContext? {
        guard let top = door.topOverlay else { return nil }
        switch top {
        case .ask(let presentation):
            if life.asks.isOpenedAskSettled(id: presentation.id) { return nil }
            guard let ref = life.asks.openedAsk(for: presentation.id) else { return nil }
            let ask = life.asks.ask(ref)
            let check = ask?.check
            let title = check.map { AskLook(check: $0).title(fallback: ask?.title ?? "") } ?? ask?.title ?? "this ask"
            let prompt = check?.draft != nil ? "Ask Life to change this draft…" : "Ask about this…"
            return OverlayContext(
                ref: ref,
                title: title,
                matter: check?.conversationMatter,
                prompt: prompt
            )
        case .matter(let presentation):
            let title = presentation.title ?? "this matter"
            return OverlayContext(
                ref: presentation.matterId,
                title: title,
                matter: presentation.matterId,
                prompt: "Ask about \(title)…"
            )
        case .profile(let presentation):
            let title = presentation.name ?? life.parties.byRef[presentation.ref]?.name ?? "this person"
            return OverlayContext(
                ref: presentation.ref,
                title: title,
                matter: nil,
                prompt: "Ask about \(title)…"
            )
        default:
            return nil
        }
    }

    /// Stable identity of the surface currently owning the composer: stays constant while an opening Ask overlay
    /// resolves so words typed during lookup survive resolution, and changes when opening, dismissing, or settling a
    /// card so unsent text/attachments never leak across destinations.
    private var composerOwner: String {
        guard let top = door.topOverlay else { return "thread" }
        switch top {
        case .ask(let presentation):
            if life.asks.isOpenedAskSettled(id: presentation.id) { return "settled:\(presentation.id)" }
            if let ref = life.asks.openedAsk(for: presentation.id) { return "ask:\(presentation.id):\(ref)" }
            return "ask:\(presentation.id)"
        case .matter(let presentation): return "matter:\(presentation.id)"
        case .profile(let presentation): return "profile:\(presentation.id)"
        default: return "thread"
        }
    }

    private var isResolvingAskOverlay: Bool {
        guard case .ask(let presentation) = door.topOverlay else { return false }
        return life.asks.openedAsk(for: presentation.id) == nil && !life.asks.isOpenedAskSettled(id: presentation.id)
    }

    private var askField: some View {
        // While he names who an ask is about, the field searches his people and its Send names them (`nameTyped`).
        let isNaming = life.asks.naming != nil
        return AskField(
            text: isNaming ? Binding(get: { life.asks.namingWords }, set: { life.asks.namingWords = $0 }) : $text,
            attachments: $attachments, canAttach: !isNaming, isWorking: thread.isWorking && !isNaming,
            isSpeaking: $isSpeaking,
            isFocused: $isAsking,
            contextPrompt: isNaming ? "Type or say their name" : activeOverlayContext?.prompt,
            contextTarget: isNaming ? "naming:\(life.asks.naming ?? "")" : activeOverlayContext?.ref,
            composerOwner: isNaming ? "naming:\(life.asks.naming ?? "")" : composerOwner,
            draftEdit: life.asks.draftEdit,
            send: isNaming
                ? {
                    let target = life.pairedLife
                    Task { await life.nameTyped(for: target) }
                } : send,
            stop: { Task { await thread.stop() } },
            cancelDraftEdit: { life.asks.cancelDraftEdit() }
        )
        .sendFlightSource(sendFlight)
        .padding(.leading, Metrics.Spacing.l)
        .padding(.trailing, sideBar == .trailing ? Metrics.Spacing.xs : Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.s)
        .opacity(isPhraseShown ? 0 : 1).allowsHitTesting(!isPhraseShown)
    }

    /// The files the phone may keep a copy of: his thread's, and the tray's.
    private var keptFileIDs: Set<String> {
        Set(thread.entries.flatMap { $0.files ?? [] }.map(\.id) + attachments.compactMap(\.sent?.id))
    }

    /// Puts `words` in the field to send or change, and focuses it.
    private func fillAsk(_ words: String) {
        text = words
        isAsking = true
    }

    private func dismissKeyboard() {
        isAsking = false
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    /// Back to the thread, nothing open over it.
    private func toThread() { door.closeAll() }

    /// Sends queued card answers and offline typed asks once Life is reachable again (foreground or in-app reconnect).
    private func flushOnReconnect() async {
        await life.flushQueued()
        await thread.sendWaiting(screen: life.asks.threadScreen)
    }

    /// Opens any `life:` ref in its full-screen view (Matter, Person profile, or Ask).
    private func open(
        _ ref: String, name: String? = nil, origin: String? = nil, client: String? = nil, kind: String? = nil
    ) {
        dismissKeyboard()
        switch LifeRefPage(ref, kind: kind, hasHeldAsk: life.asks.ask(ref) != nil) {
        case .matter:
            door.open(
                .matter(
                    MatterPresentation(
                        matterId: ref, title: name,
                        origin: origin ?? life.pairedOrigin?.absoluteString,
                        client: client ?? life.pairedClientID,
                        pairing: life.asks.pairing, sourceID: nil)))
        case .profile:
            door.open(
                .profile(
                    ProfilePresentation(
                        ref: LifeRefPage.profileRef(of: ref), name: name, origin: origin, client: client, sourceID: nil)
                ))
        case .ask: door.open(.ask(.ref(ref, origin: origin, client: client, sourceID: nil)))
        case .evidence: door.open(.ask(.evidence(ref, origin: origin, client: client, sourceID: nil)))
        }
    }

    private func send() {
        // Hand-editing a draft in the same persistent field updates the draft and stays on the Ask.
        if life.asks.draftEdit != nil {
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return }
            isAsking = false
            text = ""
            let target = life.pairedLife
            Task { await life.commitDraftEdit(trimmed, for: target) }
            return
        }
        // Wait until an opening Ask overlay resolves before routing Send so words never leak into the main chat.
        guard !isResolvingAskOverlay else { return }
        // His photos and files go once Life's Mac holds every one (Send is off until then); with files, words about a
        // matter go to Life, not its conversation (`LifeThread.tell`).
        let files = attachments.compactMap(\.sent)
        guard files.count == attachments.count else { return }
        // An open Ask, Matter, or Profile sends a normal turn about that item and returns to the main chat.
        let about = activeOverlayContext
        let screen = Onboarding.screen(
            life.asks.threadScreen, asking: onboarding.next,
            isOpeningShown: life.isPaired && isInterviewShown && door.shown.isEmpty)
        let sent =
            if let about {
                thread.tell(about: about.ref, titled: about.title, matter: about.matter, text, files: files)
            } else {
                thread.ask(text, files: files, screen: screen)
            }
        text = ""
        guard let sent else { return }
        isAsking = false
        attachments = []
        sendFlight.launch(entryID: sent)
        if about != nil {
            door.closeOverlays()
        } else if screen.tab == Onboarding.setupInterviewTab {
            onboarding.answer(.setupInterview, isLeft: false)
        }
    }

    /// The iPhone Duo: its system bar on the side (folded, or unfolded on its side), or unfolded upright.
    private var hasControlsInSystemBar: Bool { sideBar != nil || (sizeClass == .regular && heightClass == .regular) }

    private var isRecording: Bool {
        if case .recording = capture.status.recording { true } else { false }
    }

    /// Unified Liquid Glass top bar on regular iPhones: one persistent round Liquid Glass button (Pendant with Settings
    /// folded inside) inside `GlassEffectContainer` that glides and morphs smoothly into the circular `<` Back button
    /// when an Ask, Matter, or Profile overlay opens.
    private var buttons: some View {
        let isOverlayOpen = door.topOverlay != nil
        return GlassEffectContainer(spacing: Metrics.Spacing.xl) {
            HStack(spacing: Metrics.Spacing.s) {
                if !isOverlayOpen {
                    if life.isOutOfReach {
                        offlineButton
                            .floatingTapTarget()
                            .glassEffect(.regular.interactive(), in: .circle)
                            .glassEffectID("offline", in: navGlass)
                    }
                    Spacer(minLength: 0)
                    #if DEV_VARIANT
                        DevVariantBarPill()
                        Spacer(minLength: 0)
                    #endif
                    #if DEBUG
                        galleryButton
                            .floatingTapTarget()
                            .glassEffect(.regular.interactive(), in: .circle)
                            .glassEffectID("gallery", in: navGlass)
                    #endif
                }
                primaryNavButton
                    .floatingTapTarget()
                    .glassEffect(.regular.interactive(), in: .circle)
                    .glassEffectID("primary-nav", in: navGlass)
                if isOverlayOpen {
                    Spacer(minLength: 0)
                }
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .padding(.vertical, Metrics.Spacing.xs)
        }
        .motion(Motion.zoomOpen, value: isOverlayOpen)
    }

    /// The one top button: the Pendant (Settings folded inside) on the chat, `<` Back while an overlay is open.
    private var primaryNavButton: some View {
        let isOverlayOpen = door.topOverlay != nil
        return Button {
            if isOverlayOpen {
                door.requestCloseTopOverlay()
            } else {
                door.open(.pendant)
            }
        } label: {
            ZStack {
                if isOverlayOpen {
                    Glyph(.back, size: 24)
                        .foregroundStyle(Palette.fg)
                        .transition(.scale.combined(with: .opacity))
                } else {
                    pendantMark
                        .transition(.scale.combined(with: .opacity))
                }
            }
            .motion(Motion.standard, value: isOverlayOpen)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(isOverlayOpen ? "Back" : (isRecording ? "Pendant, recording" : "Pendant, not recording"))
    }

    /// The iPhone Duo's vertical system rail: one stable `ToolbarItem` that morphs smoothly in place between the
    /// single Pendant button (with Settings folded inside) and the `<` Back button without rebuilding the toolbar.
    @ToolbarContentBuilder private var rightControls: some ToolbarContent {
        let isOverlayOpen = door.topOverlay != nil
        #if DEBUG
            if !isOverlayOpen {
                ToolbarItem(placement: .topBarTrailing) { galleryButton }
            }
        #endif
        if !isOverlayOpen, life.isOutOfReach {
            ToolbarItem(placement: .topBarTrailing) { offlineButton }
        }
        ToolbarItem(placement: .topBarTrailing) { primaryNavButton }
        #if DEV_VARIANT
            if !isOverlayOpen {
                ToolbarSpacer(.fixed, placement: .topBarTrailing)
                ToolbarItemGroup(placement: .topBarTrailing) {
                    DevVariantRailButtons()
                }
            }
        #endif
    }

    private var offlineButton: some View {
        Button {
            door.open(.settings(.connection))
        } label: {
            Text("!")
                .font(.rowTitle)
                .foregroundStyle(Palette.flag)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Life is out of reach")
    }

    #if DEBUG
        private var galleryButton: some View {
            Button {
                door.open(.gallery)
            } label: {
                Glyph(.paintbrush)
                    .foregroundStyle(Palette.fg)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Component gallery")
        }
    #endif

    private var pendantMark: some View {
        Group {
            if isRecording {
                StateDot(color: Palette.fg, isLit: true)
            } else {
                Circle().strokeBorder(Palette.muted, lineWidth: 1.6).frame(
                    width: Metrics.dot, height: Metrics.dot)
            }
        }
    }
}

/// Which side the system bar stands on, nil when it is at the top (`toolbarVerticalEdge`, iOS 27.1).
private struct SideBarReader: ViewModifier {
    @Binding var edge: HorizontalEdge?

    func body(content: Content) -> some View {
        if #available(iOS 27.1, *) { content.modifier(Read(edge: $edge)) } else { content }
    }

    @available(iOS 27.1, *)
    private struct Read: ViewModifier {
        @Environment(\.toolbarVerticalEdge) private var shown
        @Binding var edge: HorizontalEdge?
        func body(content: Content) -> some View { content.onChange(of: shown, initial: true) { edge = shown } }
    }
}

extension View {
    /// Notes on the thread that he opened `screen`: a phone change, sent with his next words.
    func notesOpening(_ screen: PhoneChange.Value) -> some View { modifier(OpeningNote(screen: screen)) }
}

private struct OpeningNote: ViewModifier {
    /// None in a preview.
    @Environment(LifeStore.self) private var life: LifeStore?
    let screen: PhoneChange.Value

    func body(content: Content) -> some View { content.onAppear { life?.thread.note(.opened, screen) } }
}

extension View {
    /// A floating top button's round 44 pt glass. Only the floating bar sets it: in the Duo's rail the system sizes the
    /// round glass itself, and a fixed frame there stretches it into a tall pill.
    fileprivate func floatingTapTarget() -> some View {
        frame(width: Metrics.tapTarget, height: Metrics.tapTarget).contentShape(.circle)
    }
}
