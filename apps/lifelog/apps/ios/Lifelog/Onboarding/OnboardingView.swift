import Capture
import Foundation
import Incidents
import LifeConnector
import SwiftUI

/// The first pairing, in the thread under the greeting: Life's line, then "Set up your phone", one list with an Allow per
/// row (docs/design/2026-11-29-setup-permissions), then his messaging apps and the setup interview, asked in turn. A
/// row not tapped just waits. This run's turns are not kept: a relaunch shows the list while a row waits, then what is
/// still to ask, and the ones he left.
struct OnboardingView: View {
    /// One thing on screen this run: Life's words, his answer, the setup list, or the apps box.
    private enum Turn {
        case life(String)
        case me(String)
        case setup
        case apps
    }

    /// Whether this run's setup conversation has turns: the opening screen then leaves out what waits on him.
    @Binding var isTalking: Bool
    @Binding var isInterviewShown: Bool
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(CaptureStore.self) private var capture
    @Environment(LifeStore.self) private var life
    @Environment(\.scenePhase) private var scenePhase

    @State private var turns: [Turn] = []
    /// The steps whose line was put this run.
    @State private var put: Set<OnboardingStep> = []
    /// Whether the opening lines were put: a step's line waits for them.
    @State private var isOpen = false
    /// Whether Life's "it waits with the rest" was said: once a run.
    @State private var hasSaidWaits = false

    /// The setup list: the row whose Why? is open, and his pick under each (Life's, 0, until he picks).
    @State private var whyOpen: PhoneAccess?
    @State private var picks: [PhoneAccess: Int] = [:]

    /// The pendant's pairing: since it began, and whether it was given up.
    @State private var pairingSince: Date?
    @State private var hasGivenUp = false

    /// The apps he ticked, the list frozen at Connect, and where each row stands while it signs in.
    @State private var ticked: Set<String> = []
    @State private var frozen: [Integration]?
    @State private var rowStates: [String: AppsBox.Row.State] = [:]
    @State private var isAppsDone = false
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var signingIn: Integration?
    @State private var signInQueue: [Integration] = []

    var body: some View {
        // Inside the thread's scroll: the opening keeps the greeting at the top, so the newest turn is brought into view
        // here, above the field, rather than by the thread's own end.
        ScrollViewReader { proxy in
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                ForEach(Array(turns.enumerated()), id: \.offset) { _, turn in
                    turnView(turn).appears(Motion.arrives)
                }
                if let step = onboarding.next, put.contains(step) { controls(step).appears(Motion.arrives) }
                Color.clear.frame(height: .zero).id(Self.now)
                ForEach(onboarding.left, id: \.self) { step in leftRow(step) }
            }
            .onChange(of: turns.count) { Motion.animate { proxy.scrollTo(Self.now, anchor: .bottom) } }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task { await open() }
        .onChange(of: turns.isEmpty, initial: true) { isTalking = !turns.isEmpty }
        .onDisappear { isTalking = false }
        .onChange(of: onboarding.next, initial: true) { putStep() }
        // Back from iOS Settings, every access is read again.
        .onChange(of: scenePhase) {
            if scenePhase == .active { Task { await onboarding.permissions.refresh(noting: life.thread) } }
        }
        .onChange(of: pendantPairing) { if pendantPairing == .paired { pairingSince = nil } }
        .givesUpPairing(since: pairingSince, phase: { pendantPairing }, hasGivenUp: $hasGivenUp)
    }

    // MARK: Turns

    @ViewBuilder private func turnView(_ turn: Turn) -> some View {
        switch turn {
        case .life(let words): lifeSays(words)
        case .me(let words): HisAnswer(words: words)
        case .setup:
            setupCard
            if PhoneAccess.allCases.allSatisfy({ !PhoneAccess.isWaiting(onboarding.status($0)) }) {
                lifeSays(Onboarding.allOnPhone).appears(Motion.arrives)
            }
        case .apps: appsBox
        }
    }

    private func lifeSays(_ words: String) -> some View {
        MarkdownView(text: words)
            .font(.body15).foregroundStyle(Palette.fg)
            .fixedSize(horizontal: false, vertical: true)
            // Life's words land whole, from blur (the word-by-word ink is gone, 29 Nov).
            .arrives(after: 0)
    }

    /// Where the newest turn ends: scrolled to as each turn lands.
    private static let now = "onboarding-now"

    private func say(_ words: String) { turns.append(.life(words)) }
    private func mine(_ words: String) { turns.append(.me(words)) }

    /// A step he left: an ask, counted, that asks it again on its tap.
    private func leftRow(_ step: OnboardingStep) -> some View {
        ThreadItemRow(
            title: step.leftTitle, state: .later,
            face: .symbol(step == .messaging ? "bubble.left.and.bubble.right" : "text.bubble"),
            line: Onboarding.leftLine, canFold: false,
            toggle: {
                // Asked again, its words come back.
                put.remove(step)
                onboarding.ask(again: step)
            }
        ) { EmptyView() }
        .appears(Motion.arrives)
    }

    // MARK: Steps

    /// Reads what iOS and Life answer, then puts Life's line and the setup list, once: on the first run, and on a later
    /// one while a row still waits.
    private func open() async {
        await onboarding.refresh()
        let isWaiting = PhoneAccess.allCases.contains { PhoneAccess.isWaiting(onboarding.status($0)) }
        if turns.isEmpty, onboarding.record.answered.isEmpty || isWaiting {
            let sources =
                life.integrations.value?.all.filter { $0.group == .sources && $0.isOn }.map(\.name) ?? []
            say(Onboarding.introduction(reading: sources) + " " + Onboarding.leaveAny(PhoneAccess.allCases.count))
            turns.append(.setup)
        }
        isOpen = true
        putStep()
    }

    /// Puts the current step's line, once.
    private func putStep() {
        guard isOpen, let step = onboarding.next, !put.contains(step) else { return }
        say(step.why + " **" + step.question + "**")
        put.insert(step)
        if step == .messaging { turns.append(.apps) }
    }

    @ViewBuilder private func controls(_ step: OnboardingStep) -> some View {
        if step == .setupInterview {
            interview(step)
                .onAppear { isInterviewShown = true }
                .onDisappear { isInterviewShown = false }
        }
        // The messaging step's controls are its box, put as a turn.
    }

    /// The setup interview: nothing to grant, so one quiet Later; his first words, in the field, answer it (`RootView`).
    private func interview(_ step: OnboardingStep) -> some View {
        AnswerPills(
            answers: [UICopy.later], hasLater: false, isOneRow: true, identify: AID.onboarding,
            say: { word in
                mine(word)
                left(step)
            })
    }

    /// His Later: the step waits with the rest, said once.
    private func left(_ step: OnboardingStep) {
        onboarding.answer(step, isLeft: true)
        guard !hasSaidWaits else { return }
        hasSaidWaits = true
        say(Onboarding.waits)
    }

    // MARK: Set up your phone

    /// One card: its head and count, then a row per access, in the design's order.
    private var setupCard: some View {
        let done = PhoneAccess.allCases.filter { !PhoneAccess.isWaiting(onboarding.status($0)) }.count
        return VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            HStack(spacing: Metrics.Spacing.m) {
                ItemDisc(face: .symbol("list.bullet"))
                VStack(alignment: .leading, spacing: 2) {
                    Text(Onboarding.setUpPhone).font(.rowTitle)
                    Text("\(done) of \(PhoneAccess.allCases.count) done").font(.line).foregroundStyle(Palette.muted)
                        .contentTransition(.numericText())
                }
            }
            VStack(spacing: 0) {
                ForEach(PhoneAccess.allCases, id: \.self) { setupRow($0) }
            }
        }
        .padding(Metrics.Spacing.m + 2)
        .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.sheet))
        .motion(Motion.standard, value: whyOpen)
    }

    private func setupRow(_ access: PhoneAccess) -> some View {
        let status = onboarding.status(access)
        let battery = capture.status.batteryPercent.map { "battery \($0.value)%" }
        return VStack(alignment: .leading, spacing: 0) {
            SetupRow(
                access: access, line: access.line(status, paired: battery), status: status, isOpen: whyOpen == access,
                toggle: { whyOpen = whyOpen == access ? nil : access }
            ) {
                rowControl(access, status)
            } detail: {
                why(access, status)
            }
            if access == .pendant, pairingSince != nil || hasGivenUp, status != .allowed {
                PendantPairingBox(name: "Your \(pendantName)", pairing: pendantPairing, battery: nil)
                    .padding(.leading, Metrics.disc + Metrics.Spacing.m).padding(.bottom, Metrics.Spacing.s)
                    .appears(Motion.arrives)
            }
        }
    }

    /// Not asked: its Allow (Pair for the pendant). Limited or off: Settings. Allowed: nothing.
    @ViewBuilder private func rowControl(_ access: PhoneAccess, _ status: PhoneAccess.Status) -> some View {
        if status == .notAsked {
            SetupPill(title: access.allow, isBusy: isBusy(access)) { allow(access) }
                .accessibilityIdentifier(AID.onboarding(access.rawValue))
        } else if PhoneAccess.needsSettings(status) {
            SetupPill(title: "Settings", isFilled: false) { openSettings() }
                .accessibilityIdentifier(AID.onboarding("settings-\(access.rawValue)"))
        }
    }

    /// Why? under its row: the line, the example, the iPhone's two asks, the choice, how to change it, the note.
    @ViewBuilder private func why(_ access: PhoneAccess, _ status: PhoneAccess.Status) -> some View {
        Text(access.why).font(.body15).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
        SetupExample(access: access)
        if access == .location, PhoneAccess.isWaiting(status) {
            heading("The iPhone asks twice")
            NumberedSteps(steps: PhoneAccess.twice)
        }
        if let choices = access.choices, status == .notAsked || status == .skipped {
            heading(choices.heading)
            ChoiceCards(options: choices.options, chosen: pick(access)) { choose(access, $0) }
        }
        if PhoneAccess.needsSettings(status) {
            heading("To change it")
            NumberedSteps(steps: access.fix(status))
        }
        if let note = access.note, status == .notAsked {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.xs) {
                Image(systemName: "lock").font(.meta)
                Text(note).font(.line)
            }
            .foregroundStyle(Palette.muted)
        }
    }

    private func heading(_ words: String) -> some View {
        Text(words).font(.heading).foregroundStyle(Palette.muted).padding(.top, Metrics.Spacing.xs / 2)
    }

    /// His pick under a row's Why?: the pendant's last is "I don't have one", kept, so its row reads skipped.
    private func pick(_ access: PhoneAccess) -> Int {
        access == .pendant && onboarding.record.hasNoPendant ? PhoneAccess.noPendantIndex : picks[access] ?? 0
    }

    private func choose(_ access: PhoneAccess, _ index: Int) {
        picks[access] = index
        if access == .pendant { onboarding.setNoPendant(index == PhoneAccess.noPendantIndex) }
    }

    private func isBusy(_ access: PhoneAccess) -> Bool {
        if let kind = PermissionsStore.kind(access) { return onboarding.permissions.asks[kind] == .saving }
        if case .failed = pendantPairing { return false }
        return pairingSince != nil
    }

    /// His Allow: iOS asks, with his pick; the pendant's Pair makes iOS ask for Bluetooth, then pairs.
    private func allow(_ access: PhoneAccess) {
        Task {
            await onboarding.allow(access, pick: pick(access))
            if access == .pendant, onboarding.permissions.bluetooth != .off { await startPairing() }
        }
    }

    private func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
    }

    // MARK: The pendant

    private var pendantName: String { PhoneAccess.pendant.choices?.options[pick(.pendant)].title ?? "pendant" }

    private var pendantPairing: PendantPairing {
        let caughtUp = pairingSince.map { since in capture.lastCaughtUp.map { !($0 < since) } ?? false } ?? false
        return .of(connection: capture.shown.connection, hasCaughtUp: caughtUp, hasGivenUp: hasGivenUp)
    }

    private func startPairing() async {
        pairingSince = .now
        hasGivenUp = false
        await capture.reconnect()
    }

    // MARK: The messaging apps

    private var appsBox: some View {
        let list = frozen ?? life.integrations.value?.messaging.filter { $0.isSignedInFromPhone && !$0.isOn } ?? []
        let rows = list.map { integration in
            let network = integration.network ?? ""
            return AppsBox.Row(
                network: network, name: integration.name, note: integration.why,
                isTicked: ticked.contains(network), state: rowStates[network] ?? .pick)
        }
        return AppsBox(
            rows: rows, buttonTitle: isAppsDone ? nil : ticked.isEmpty ? UICopy.later : "Connect", onTick: tick,
            onButton: pressed)
    }

    private func tick(_ network: String) {
        guard !isAppsDone else { return }
        if ticked.contains(network) { ticked.remove(network) } else { ticked.insert(network) }
    }

    /// The box's one button: his Later, or Connect on the ticked rows, kept while each signs in.
    private func pressed() {
        guard !isAppsDone else { return }
        isAppsDone = true
        guard !ticked.isEmpty else {
            mine(UICopy.later)
            return left(.messaging)
        }
        frozen = life.integrations.value?.messaging.filter { ticked.contains($0.network ?? "") }
        signInQueue = frozen ?? []
        Task { await connectNext() }
    }

    /// One sign-in at a time, in the box's order.
    private func connectNext() async {
        guard !signInQueue.isEmpty else { return finishConnecting() }
        let next = signInQueue.removeFirst()
        rowStates[next.network ?? ""] = .busy
        signingIn = next
        door?.open(.networkSignIn(SignInAsk(network: next.network ?? "", title: next.name))) {
            Task { await signedIn() }
        }
    }

    /// The sheet is gone: what Life says the network is now, then the next one.
    private func signedIn() async {
        guard let done = signingIn else { return }
        signingIn = nil
        await life.refreshIntegrations()
        let network = done.network ?? ""
        let state: AppsBox.Row.State =
            life.integrations.value?.integration("network:\(network)")?.isOn == true ? .on : .off("Not yet")
        rowStates[network] = state
        await connectNext()
    }

    private func finishConnecting() {
        let isConnected = rowStates.values.contains {
            if case .on = $0 { true } else { false }
        }
        guard isConnected else { return left(.messaging) }
        onboarding.answer(.messaging, isLeft: false)
        say(Onboarding.chatsArrive)
    }
}
