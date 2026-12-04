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
    /// Shared namespace connecting chat link rows with native `.navigationTransition(.zoom)` covers.
    @Namespace private var zoomNamespace
    /// A phrase is shown to someone (`PhraseShown`): the field and the top controls fade.
    @State private var isPhraseShown = false
    @State private var text = ""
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
    private var screen: MainSessionScreen { life.queued.threadScreen(open: life.opened) }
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
                        ThreadView(
                            thread: thread, screen: screen, actions: actions,
                            hasTrailingSideBar: sideBar == .trailing,
                            onDismissKeyboard: dismissKeyboard,
                            top: { topControls }, field: { askField },
                            isInterviewShown: $isInterviewShown
                        )
                        .id(life.parties.generation.current)
                    }
                    .modifier(SideBarReader(edge: $sideBar))
                    .toolbar(hasControlsInSystemBar ? .visible : .hidden, for: .navigationBar)
                    .toolbar {
                        if hasControlsInSystemBar {
                            if #available(iOS 27.1, *) {
                                rightControls.axisBehavior(.verticalPreferred)
                            } else {
                                rightControls
                            }
                        }
                    }
                }
                .transition(.opacity)
            }

            LaunchSplashOverlay(replayToken: splashReplayToken)
        }
        .motion(Motion.onboardingStep, value: showsDedicatedOnboarding)
        .onPreferenceChange(PhraseShown.self) { shown in Motion.animate { isPhraseShown = shown } }
        // Never keep the keyboard open when presenting any sheet or full-screen Ask/Matter/Profile view.
        .onChange(of: door.shown.count) { _, count in
            if count > 0 { dismissKeyboard() }
        }
        // The ring is round the whole screen; a sheet covers it. Off until he turns it on.
        .overlay { if aura.isOn { halo } }
        .environment(\.designCatalog, life.designCatalog)
        .environment(\.sendFlight, sendFlight)
        #if DEV_VARIANT
            .environment(devVariants)
        #endif
        .outsideThreadDoor(door, zoomNamespace: zoomNamespace)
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
        .onChange(of: capture.routeToOpen, initial: true) {
            guard let route = capture.routeToOpen else { return }
            capture.routeToOpen = nil
            dismissKeyboard()
            if case .card(let pushId, let card, let origin) = route {
                door.closeAll(animated: false)
                door.open(.ask(.notification(pushId: pushId, kept: card, origin: origin)), animated: false)
            } else {
                toThread()
                thread.scroll.go(.follow(nil))
                Task { await life.refreshItems() }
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
            case .open(let ref): open(ref)
            case .ignore: break
            }
        }
        // A `life:` link in Life's words (`life-open:`, made by `[Inline].attributed`) opens its full-screen view.
        .environment(
            \.openURL,
            OpenURLAction { url in
                guard let ref = URL.lifeRef(url) else { return .systemAction }
                open(ref, name: URL.lifeName(url))
                return .handled
            }
        )
        .font(.body15)
        .tint(Palette.fg)
    }

    @ViewBuilder private var topControls: some View {
        if !hasControlsInSystemBar && !isPhraseShown { buttons }
    }

    private var askField: some View {
        AskField(
            text: $text, isWorking: thread.isWorking, isSpeaking: $isSpeaking, isFocused: $isAsking,
            telling: life.telling, send: send,
            stop: { Task { await thread.stop() } }, cancelTelling: { life.telling = nil }
        )
        .sendFlightSource(sendFlight)
        .padding(.leading, Metrics.Spacing.l)
        .padding(.trailing, sideBar == .trailing ? Metrics.Spacing.xs : Metrics.Spacing.l)
        .padding(.vertical, Metrics.Spacing.s)
        .opacity(isPhraseShown ? 0 : 1).allowsHitTesting(!isPhraseShown)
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
        await thread.sendWaiting(screen: screen)
    }

    /// Opens any `life:` ref in its full-screen view (Matter, Person profile, or Ask).
    private func open(_ ref: String, name: String? = nil) {
        dismissKeyboard()
        if ref.hasPrefix("matter_") {
            door.open(.matter(MatterPresentation(matterId: ref, title: name, sourceID: nil)))
        } else if ref.hasPrefix("person:") {
            door.open(.profile(ProfilePresentation(ref: ref, name: name, sourceID: nil)))
        } else {
            door.open(.ask(.ref(ref, sourceID: nil)))
        }
    }

    private var actions: BlockActions {
        BlockActions(say: {
            thread.ask($0, screen: screen)
        })
    }

    private func send() {
        let previousLast = thread.entries.last?.id
        defer {
            if let sent = thread.entries.last?.id, sent != previousLast { sendFlight.launch(entryID: sent) }
        }
        // "Tell Life about this" sends a normal turn about the armed item.
        if let telling = life.telling {
            if thread.tell(about: telling.ref, titled: telling.title, matter: telling.matter, text) != nil {
                life.telling = nil
                isAsking = false
            }
            text = ""
            return
        }
        // Sent: the keyboard goes. The field is disabled while Life writes and would take the focus back after it.
        isAsking = false
        if thread.send(
            text, screen: screen, asking: onboarding.next,
            isInterviewShown: life.isPaired && isInterviewShown && door.shown.isEmpty)
        {
            onboarding.answer(.setupInterview, isLeft: false)
        }
        text = ""
    }

    /// The iPhone Duo: its system bar on the side (folded, or unfolded on its side), or unfolded upright.
    private var hasControlsInSystemBar: Bool { sideBar != nil || (sizeClass == .regular && heightClass == .regular) }

    private var isRecording: Bool {
        if case .recording = capture.status.recording { true } else { false }
    }

    /// Option A top bar: Settings on the top-left (with a coral "!" connection shortcut only when offline),
    /// and the Pendant dot on the top-right.
    private var buttons: some View {
        HStack(spacing: Metrics.Spacing.s) {
            settingsButton
            if life.isOutOfReach {
                Button {
                    door.open(.settings(.connection))
                } label: {
                    Text("!")
                        .font(.rowTitle)
                        .foregroundStyle(Palette.flag)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                }
                .accessibilityLabel("Life is out of reach")
            }
            Spacer()
            #if DEV_VARIANT
                DevVariantBarPill()
                Spacer()
            #endif
            #if DEBUG
                galleryButton
            #endif
            pendantButton
        }
        .buttonStyle(.glass).buttonBorderShape(.circle).padding(.horizontal, Metrics.Spacing.l)
    }

    /// The iPhone Duo's controls in the system bar.
    @ToolbarContentBuilder private var rightControls: some ToolbarContent {
        #if DEBUG
            ToolbarItem(placement: .topBarTrailing) { galleryButton }
        #endif
        if life.isOutOfReach {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    door.open(.settings(.connection))
                } label: {
                    Text("!")
                        .font(.rowTitle)
                        .foregroundStyle(Palette.flag)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                }
                .accessibilityLabel("Life is out of reach")
            }
        }
        ToolbarItem(placement: .topBarTrailing) { settingsButton }
        ToolbarItem(placement: .topBarTrailing) { pendantButton }
        #if DEV_VARIANT
            ToolbarSpacer(.fixed, placement: .topBarTrailing)
            ToolbarItemGroup(placement: .topBarTrailing) {
                DevVariantRailButtons()
            }
        #endif
    }

    private var settingsButton: some View {
        Button {
            door.open(.settings(nil))
        } label: {
            Glyph(.settings)
                .foregroundStyle(Palette.fg)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
        }
        .accessibilityLabel("Settings")
        .accessibilityIdentifier("top.settings")
    }

    #if DEBUG
        private var galleryButton: some View {
            Button {
                door.open(.gallery)
            } label: {
                Glyph(.paintbrush)
            }
            .accessibilityLabel("Component gallery")
        }
    #endif

    /// The pendant: its dot; a tap opens it.
    private var pendantButton: some View {
        Button {
            door.open(.pendant)
        } label: {
            Group {
                if isRecording {
                    StateDot(color: Palette.fg, isLit: true)
                } else {
                    Circle().strokeBorder(Palette.muted, lineWidth: 1.6).frame(
                        width: Metrics.dot, height: Metrics.dot)
                }
            }
            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
        }
        .accessibilityLabel(isRecording ? "Pendant, recording" : "Pendant, not recording")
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
