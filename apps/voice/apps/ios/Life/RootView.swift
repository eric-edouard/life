import Incidents
import LifeConnector
import SwiftUI
import UIKit

/// The whole app: the thread, the field at the bottom, the edge, and two round buttons at the top (what waits on him,
/// the pendant), which the iPhone Duo puts in its system bar instead. No tab bar and no other screen: settings,
/// connection, diagnostics, backup, a pairing and a profile are turns (`ThreadTurns.phoneAnswer`, `PairingCard`,
/// `LifeThread.showProfile`); the Pendant and what only iOS draws open over it.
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
                            top: { topControls }, field: { askField },
                            isInterviewShown: $isInterviewShown
                        )
                        .id(life.parties.generation.current)
                    }
                    .modifier(SideBarReader(edge: $sideBar))
                    // On the iPhone Duo, in every posture, the system bar holds them under its status bar (Apple's iPhone Duo
                    // guidance): the pendant, then what waits on him as two badged icons, a group of its own.
                    .toolbar(hasControlsInSystemBar ? .visible : .hidden, for: .navigationBar)
                    .toolbar {
                        if hasControlsInSystemBar {
                            // Custom views stay in a horizontal bar unless they prefer the side one (iOS 27.1).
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
        // A voice being named takes the field's words; the field opens for them.
        .onChange(of: text) { if life.naming != nil { life.namingWords = text } }
        .onChange(of: life.naming) { if life.naming != nil { isAsking = true } else { text = "" } }
        // The ring is round the whole screen; a sheet covers it. Off until he turns it on.
        .overlay { if aura.isOn { halo } }
        .environment(\.designCatalog, life.designCatalog)
        .environment(\.sendFlight, sendFlight)
        #if DEV_VARIANT
            .environment(devVariants)
        #endif
        .outsideThreadDoor(door)
        .onChange(of: thread.latestLandedAnswer) {
            Task { await life.refreshDesignCatalog() }
        }
        .environment(\.windowSizeClass, sizeClass)
        .preferredColorScheme(appearance.scheme)
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            sync.becameActive()
            await life.refreshOnForeground()
            await flushOnReconnect()
            await thread.keepWarm()
        }
        // A new card's push reads the asks again; a tapped notification lands on the thread with its ask unfolded;
        // back in reach, the held answers and queued asks go.
        .onChange(of: capture.cardPushes) { Task { await life.refreshItems() } }
        .onChange(of: capture.routeToOpen) {
            guard let route = capture.routeToOpen else { return }
            capture.routeToOpen = nil
            toThread()
            if case .card(let pushId, let card, let origin) = route {
                life.focus(pushId: pushId, kept: card, origin: origin)
            } else {
                thread.scroll.go(.follow(nil))
                Task { await life.refreshItems() }
            }
        }
        .onChange(of: life.hasPath) {
            if life.hasPath, scenePhase == .active, life.isOutOfReach { Task { await life.refreshItems() } }
        }
        .onChange(of: life.isOutOfReach) { if !life.isOutOfReach { Task { await flushOnReconnect() } } }
        // `life://pair?...` (from the Camera or pasted) is the pairing turn, asked there, never applied alone;
        // `life://open?ref=...` opens a `life:` ref (`LinkAction`).
        .onOpenURL { url in
            let offer = PairOffer(link: url)
            switch LinkAction(url: url, isPairLink: offer != nil, isPairing: life.pairOffer?.phase == .pairing) {
            case .pair:
                guard let offer else { return }
                offer.isFirst = !life.isPaired
                toThread()
                life.pairOffer = offer
                if life.isPaired { _ = thread.answerOnPhone("pair") }
            case .open(let ref): open(ref)
            case .ignore: break
            }
        }
        // A `life:` link in Life's words (`life-open:`, made by `[Inline].attributed`) opens here, wherever it is tapped.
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
        .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.s)
        .opacity(isPhraseShown ? 0 : 1).allowsHitTesting(!isPhraseShown)
    }

    /// Back to the thread, nothing open over it.
    private func toThread() { door.closeAll() }

    /// Sends queued card answers and offline typed asks once Life is reachable again (foreground or in-app reconnect).
    private func flushOnReconnect() async {
        await life.flushQueued()
        // ponytail: queued card answers go before queued asks, whatever order he made them in; Life orders asks by
        // when they reach it (`asked_at`) and says when each was written (`wroteAt`). One queue of both, in his
        // order, if an ask ever needs a card answer it followed.
        await thread.sendWaiting(screen: screen)
    }

    /// A `life:` ref: an ask unfolds in its row; a person's profile is the phone's answer to their name; the rest
    /// unfolds under the sentence that names it (`AnswerView`), so from elsewhere it lands on the thread.
    private func open(_ ref: String, name: String? = nil) {
        toThread()
        if life.ask(ref) != nil {
            life.focus(ref: ref)
        } else if ref.hasPrefix("person:") {
            thread.showProfile(ref, name: name ?? life.parties.byRef[ref]?.name ?? "Their profile")
        }
    }

    private var actions: BlockActions {
        BlockActions(say: {
            thread.ask($0, screen: screen)
        })
    }

    private func send() {
        // While a voice is named, the field's words are its name, not a question for Life.
        if life.naming != nil {
            Task { await life.nameTyped() }
            text = ""
            return
        }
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
        // His words answer the setup question only while it shows (`ThreadView`'s opening screen, with no sheet over
        // it): they then go on its own tab (`SETUP_INTERVIEW`), and the step is done.
        if thread.send(
            text, screen: screen, asking: onboarding.next,
            isInterviewShown: life.isPaired && isInterviewShown && door.shown.isEmpty)
        {
            onboarding.answer(.setupInterview, isLeft: false)
        }
        text = ""
    }

    /// The iPhone Duo: its system bar on the side (folded, or unfolded on its side), or unfolded upright (the only
    /// iPhone regular both ways; a large iPhone on its side is regular wide only). A regular iPhone keeps the two round
    /// buttons over the thread.
    private var hasControlsInSystemBar: Bool { sideBar != nil || (sizeClass == .regular && heightClass == .regular) }

    private var isRecording: Bool {
        if case .recording = capture.status.recording { true } else { false }
    }

    private var urgent: Int { life.waitingCount ?? 0 }
    /// What waits on him, the steps he left in the first pairing's questions included.
    private var openCount: Int { (life.openCount ?? 0) + onboarding.left.count }
    private var isCountShown: Bool { openCount > 0 || life.isOutOfReach }

    /// The two round buttons: what waits on him (the round count; its tap lists every open ask in the thread, as the
    /// Duo's hand does, no call; a coral "!" while Life is out of reach, whose tap is the connection turn), and the
    /// pendant.
    private var buttons: some View {
        HStack {
            Button {
                if life.isOutOfReach {
                    _ = thread.answerOnPhone("connection")
                } else {
                    thread.showWaiting(life.openRefs ?? [])
                }
            } label: {
                Text(life.isOutOfReach ? "!" : "\(openCount)").font(.rowTitle).monospacedDigit()
                    .foregroundStyle(life.isOutOfReach ? Palette.flag : Palette.fg)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
            }
            // Nothing waits: the button is gone, its place kept (the prototype's `visibility:hidden`).
            .opacity(isCountShown ? 1 : 0).disabled(!isCountShown)
            .accessibilityHidden(!isCountShown)
            .accessibilityLabel(life.isOutOfReach ? "Life is out of reach" : "Waiting on you: \(openCount)")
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

    /// The iPhone Duo's controls, as WhatsApp and Instagram draw theirs there: the pendant on its own, then one capsule
    /// of two icons with their counts (what waits on him, neutral; the important, red), each listing its asks.
    @ToolbarContentBuilder private var rightControls: some ToolbarContent {
        #if DEBUG
            ToolbarItem(placement: .topBarTrailing) { galleryButton }
        #endif
        ToolbarItem(placement: .topBarTrailing) { pendantButton }
        ToolbarSpacer(.fixed, placement: .topBarTrailing)
        ToolbarItemGroup(placement: .topBarTrailing) {
            if isCountShown {
                Button {
                    thread.showWaiting(life.openRefs ?? [])
                } label: {
                    BadgedIcon(
                        title: "Waiting on you", symbol: "hand.raised", count: openCount, color: Palette.muted
                    )
                }
            }
            if urgent > 0 {
                Button {
                    thread.showWaiting(life.waitingRefs ?? [])
                } label: {
                    BadgedIcon(title: "Important", symbol: "exclamationmark", count: urgent, color: Palette.flag)
                }
            }
        }
        #if DEV_VARIANT
            ToolbarSpacer(.fixed, placement: .topBarTrailing)
            ToolbarItemGroup(placement: .topBarTrailing) {
                DevVariantRailButtons()
            }
        #endif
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
            // The prototype's dot: lit and breathing while it records, a hollow ring otherwise.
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
