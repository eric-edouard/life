import Incidents
import LifeConnector
import SwiftUI
import UIKit

/// The whole app: the thread, the field at the bottom, the edge, and two round buttons at the top (what waits on him,
/// the pendant), which the iPhone Duo puts in its system bar instead. No tab bar and no other screen; the rest opens
/// over it.
struct RootView: View {
    @Environment(SyncStore.self) private var sync
    @AppStorage(Appearance.key) private var appearance = Appearance.auto
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(CaptureStore.self) private var capture
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var sizeClass
    @Environment(\.verticalSizeClass) private var heightClass
    /// The one sheet that may be up: opening another replaces it, a pairing link included.
    @State private var sheet: Sheet?
    /// What is pushed over the thread: a profile, one level deep.
    @State private var profiles: [Profile] = []
    @State private var text = ""
    @State private var isSpeaking = false
    @FocusState private var isAsking: Bool
    /// A pairing is being checked (`PairSheet`): another pairing link waits for it.
    @State private var isPairing = false
    /// A pairing link that came while a sheet was up: asked once that sheet has gone.
    @State private var pendingPair: PairOffer?
    /// Whether the thread shows the opening screen, where the setup question is drawn: his words answer it only then.
    @State private var isOpeningShown = true

    private enum Sheet: Identifiable {
        case pendant, settings, link(String)
        /// A network's sign-in, from a fix card's tap.
        case signIn(SignInAsk)
        /// A pairing link the owner is asked to confirm: the lifelog server, Life, or both.
        case pair(PairOffer)

        var id: String {
            switch self {
            case .pendant: "pendant"
            case .settings: "settings"
            case .link(let ref): "link:" + ref
            case .signIn(let ask): "sign-in:" + ask.network
            case .pair(let offer): "pair:\(offer.id)"
            }
        }
    }

    /// The field, as tall as it is now: the thread keeps its last row clear of it.
    @State private var fieldHeight: CGFloat = 0
    /// The two round buttons over the thread: it starts below them.
    @State private var topHeight: CGFloat = 0
    /// The system bar stands on this side (the iPhone Duo folded, or unfolded on its side): the buttons go in it.
    @State private var sideBar: HorizontalEdge?

    private struct Profile: Hashable { let ref: String }
    @Namespace private var profileZoom

    private var thread: LifeThread { life.thread }
    /// What he sees now, as refs only: the thread, or the profile pushed over it.
    private var screen: MainSessionScreen { MainSessionScreen(open: profiles.last?.ref ?? life.opened, tab: "thread") }
    /// The edge's look, and the state the halo settings show while open.
    private let aura = AuraPreview.shared
    private var edge: EdgeState {
        life.isOutOfReach ? .still : thread.isWorking ? .working : isSpeaking ? .speaking : .rest
    }

    var body: some View {
        NavigationStack(path: $profiles) {
            ZStack {
                Palette.bg.ignoresSafeArea()
                if life.isPaired {
                    ThreadView(
                        thread: thread, screen: screen, actions: actions,
                        topHeight: hasControlsInSystemBar ? 0 : topHeight, fieldHeight: fieldHeight,
                        isOpeningShown: $isOpeningShown
                    )
                } else {
                    VStack(spacing: Metrics.Spacing.l) {
                        VStack(spacing: Metrics.Spacing.s) {
                            Text("Scan the code on your computer").font(.header)
                            Text("Open the Camera and point it at the Life window, at its last step.")
                                .font(.line).foregroundStyle(Palette.muted)
                        }
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                        Button("Pair Life") { sheet = .settings }.buttonStyle(.pill(.filled, size: .compact))
                    }
                    .padding(Metrics.Spacing.xxl)
                }
            }
            // An overlay, not an inset: an inset that fills the height (as this one did) leaves the thread only what is
            // left under it, and the thread then starts in the wrong place.
            .overlay(alignment: .top) {
                if !hasControlsInSystemBar {
                    buttons.onGeometryChange(for: CGFloat.self) {
                        $0.size.height
                    } action: {
                        topHeight = $0
                    }
                }
            }
            .modifier(SideBarReader(edge: $sideBar))
            // On the iPhone Duo, in every posture, the system bar holds them under its status bar (Apple's iPhone Duo
            // guidance): the pendant, then what waits on him as two badged icons, a group of its own.
            .toolbar(hasControlsInSystemBar ? .visible : .hidden, for: .navigationBar)
            .toolbar {
                if hasControlsInSystemBar {
                    // Custom views stay in a horizontal bar unless they prefer the side one (iOS 27.1).
                    if #available(iOS 27.1, *) { rightControls.axisBehavior(.verticalPreferred) } else { rightControls }
                }
            }
            .navigationDestination(for: Profile.self) {
                ProfileView(ref: $0.ref).zooms(from: $0.ref, in: profileZoom)
            }
        }
        // The field is on every screen, a pushed profile too: it asks with that screen's refs.
        .safeAreaInset(edge: .bottom) {
            AskField(
                text: $text, isWorking: thread.isWorking, isSpeaking: $isSpeaking, isFocused: $isAsking, send: send
            ) {
                Task { await thread.stop() }
            }
            .padding(.horizontal, Metrics.Spacing.l).padding(.bottom, Metrics.Spacing.s)
            .onGeometryChange(for: CGFloat.self) {
                $0.size.height
            } action: {
                fieldHeight = $0
            }
        }
        // A voice being named takes the field's words; the field opens for them.
        .onChange(of: text) { if life.naming != nil { life.namingWords = text } }
        .onChange(of: life.naming) { if life.naming != nil { isAsking = true } else { text = "" } }
        // The ring is round the whole screen, a pushed profile too; a sheet covers it. Off until he turns it on.
        .overlay { if aura.isOn { EdgeView(state: aura.state ?? edge, aura: aura.shown) } }
        .sheet(
            item: $sheet,
            onDismiss: {
                if let offer = pendingPair {
                    pendingPair = nil
                    sheet = .pair(offer)
                }
            }
        ) { sheet in
            switch sheet {
            case .pendant: PendantView().sheetStack()
            case .settings: SettingsPage().toolbar { CloseItem { self.sheet = nil } }.sheetStack()
            case .link(let ref): LinkSheet(ref: ref)
            case .signIn(let ask): NetworkSignInSheet(ask: ask)
            case .pair(let offer): PairSheet(offer: offer, isPairing: $isPairing).sheetStack()
            }
        }
        .environment(\.windowSizeClass, sizeClass).environment(\.profileZoom, profileZoom)
        .preferredColorScheme(appearance.scheme)
        .task(id: scenePhase == .active) {
            guard scenePhase == .active else { return }
            sync.becameActive()
            await life.refreshOnForeground()
            // ponytail: queued card answers go before queued asks, whatever order he made them in; Life orders asks by
            // when they reach it (`asked_at`) and says when each was written (`wroteAt`). One queue of both, in his
            // order, if an ask ever needs a card answer it followed.
            await thread.sendWaiting(screen: screen)
            await thread.keepWarm()
        }
        // A new card's push reads the asks again; a tapped notification lands on the thread with its ask unfolded;
        // back in reach, the held answers go.
        .onChange(of: capture.cardPushes) { Task { await life.refreshItems() } }
        .onChange(of: capture.routeToOpen) {
            guard let route = capture.routeToOpen else { return }
            capture.routeToOpen = nil
            toThread()
            Task {
                if case .card(let pushId, _, _) = route {
                    await life.focus(pushId: pushId)
                } else {
                    await life.refreshItems()
                }
            }
        }
        // The ask he was sent to is let go once it is answered or settled.
        .onChange(of: life.focused.flatMap(life.ask)?.state) { old, new in
            if old != nil, let new, [.underWay, .settled, .outdated].contains(new) { life.clearFocus() }
        }
        .onChange(of: life.signingIn) {
            guard let ask = life.signingIn else { return }
            life.signingIn = nil
            sheet = .signIn(ask)
        }
        .onChange(of: life.isOutOfReach) { if !life.isOutOfReach { Task { await life.flushQueued() } } }
        // `lifelog://pair?...` (from the Camera or pasted in Settings) is asked here, never applied alone;
        // `lifelog://open?ref=...` opens a `life:` ref (`LinkAction`).
        .onOpenURL { url in
            let offer = PairOffer(link: url)
            switch LinkAction(url: url, isPairLink: offer != nil, isPairing: isPairing) {
            case .pair:
                guard let offer else { return }
                // Over an open sheet: it goes first, and the pairing is presented when it has gone.
                if sheet == nil {
                    sheet = .pair(offer)
                } else {
                    pendingPair = offer
                    sheet = nil
                }
            case .open(let ref): open(ref)
            case .ignore: break
            }
        }
        // A `life:` link in Life's words (`life-open:`, made by `[Inline].attributed`) opens here, wherever it is tapped.
        .environment(
            \.openURL,
            OpenURLAction { url in
                guard url.scheme == "life-open",
                    let ref = url.absoluteString.dropFirst("life-open:".count).removingPercentEncoding
                else { return .systemAction }
                open(ref)
                return .handled
            }
        )
        .font(.body15)
        .tint(Palette.fg)
    }

    /// Back to the thread, nothing open over it.
    private func toThread() {
        sheet = nil
        profiles = []
    }

    /// A `life:` ref: a person's profile is pushed (a sheet closes first); an ask unfolds in its row; the rest is Life's
    /// own page in a sheet.
    private func open(_ ref: String) {
        if life.ask(ref) != nil {
            toThread()
            life.focus(ref: ref)
        } else if ref.hasPrefix("person:") {
            sheet = nil
            profiles = [Profile(ref: ref)]
        } else {
            sheet = .link(ref)
        }
    }

    private var actions: BlockActions {
        BlockActions(
            say: {
                thread.ask($0, screen: screen); return true
            }, openSettings: { sheet = .settings })
    }

    private func send() {
        // While a voice is named, the field's words are its name, not a question for Life.
        if life.naming != nil {
            Task { await life.nameTyped() }
            text = ""
            return
        }
        life.clearFocus()
        // Sent: the keyboard goes. The field is disabled while Life writes and would take the focus back after it.
        isAsking = false
        // His words answer the setup question only while it shows (`ThreadView`'s opening screen, with no profile pushed
        // and no sheet over it): they then go on its own tab (`SETUP_INTERVIEW`), and the step is done. With a turn on
        // the screen they answer that turn.
        let ask = Onboarding.screen(
            screen, asking: onboarding.next, isOpeningShown: isOpeningShown && profiles.isEmpty && sheet == nil)
        let isInterview = ask.tab == Onboarding.setupInterviewTab
        if thread.ask(text, screen: ask), isInterview {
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

    private var countText: AttributedString {
        var text = AttributedString("Waiting on you: \(openCount)")
        guard urgent > 0 else { return text }
        var red = AttributedString(" · \(urgent)")
        red.foregroundColor = Palette.flag
        text.append(red)
        return text
    }
    private var urgent: Int { life.waitingCount ?? 0 }
    /// What waits on him, the steps he left in the first pairing's questions included.
    private var openCount: Int { (life.openCount ?? 0) + onboarding.left.count }
    private var isCountShown: Bool { openCount > 0 }

    /// The two round buttons: what waits on him (its count; tap lists every open ask in the thread, as the Duo's hand does, no call), and the pendant (long press: Settings).
    private var buttons: some View {
        HStack {
            Button {
                thread.showWaiting(life.openRefs ?? [])
            } label: {
                // Life out of reach changes nothing here: the notice in the thread says it (the prototype's `.sys`).
                // The owner's temporary variant of 27 Nov 2026: "Waiting on you: N" (every open ask), then the urgent count in red.
                Text(countText)
                    .font(.rowTitle).monospacedDigit().padding(.horizontal, Metrics.Spacing.l)
                    .frame(height: Metrics.tapTarget)
            }
            .buttonBorderShape(.capsule)
            // Nothing waits: the button is gone, its place kept (the prototype's `visibility:hidden`).
            .opacity(isCountShown ? 1 : 0).disabled(!isCountShown)
            .accessibilityHidden(!isCountShown)
            .accessibilityLabel("Waiting on you: \(openCount)")
            Spacer()
            pendantButton
        }
        .buttonStyle(.glass).buttonBorderShape(.circle).padding(.horizontal, Metrics.Spacing.l)
    }

    /// The iPhone Duo's controls, as WhatsApp and Instagram draw theirs there: the pendant on its own, then one capsule
    /// of two icons with their counts (what waits on him, neutral; the important, red), each listing its asks.
    @ToolbarContentBuilder private var rightControls: some ToolbarContent {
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
    }

    /// The pendant: its dot; tap opens it, long press Settings.
    private var pendantButton: some View {
        Button {
            sheet = .pendant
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
        .contextMenu { Button("Settings") { sheet = .settings } }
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
