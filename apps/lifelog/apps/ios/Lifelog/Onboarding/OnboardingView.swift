import Capture
import Foundation
import Incidents
import LifeConnector
import SwiftUI

/// The first pairing's questions, in the thread under the greeting (docs/design/2026-11-28-onboarding): Life says why,
/// asks one thing with two pills, his answer shows as his bubble, then the system's own prompt. This run's turns are
/// not kept: a relaunch shows what is still to ask, and the ones he left.
struct OnboardingView: View {
    /// One thing on screen this run: Life's words, his answer, or a block that changes as it goes.
    private enum Turn {
        case life(String)
        case me(String)
        case pendant
        case apps
    }

    @Environment(OnboardingStore.self) private var onboarding
    @Environment(CaptureStore.self) private var capture
    @Environment(LifeStore.self) private var life

    @State private var turns: [Turn] = []
    /// The steps whose line was put this run, and the last of them.
    @State private var put: Set<OnboardingStep> = []
    @State private var lastPut: OnboardingStep?
    /// Whether the opening lines were put: a step's line waits for them.
    @State private var isOpen = false
    /// Whether Life's "it waits with the rest" was said: once a run.
    @State private var hasSaidWaits = false
    /// The step answering now: a permission iOS is asking, or the pendant pairing. It becomes known before it is done,
    /// so its controls stay and the next line waits for Life's thanks.
    @State private var asking: OnboardingStep?

    /// The pendant's pairing: since it began, and whether it was given up.
    @State private var pairingSince: Date?
    @State private var hasGivenUp = false

    /// The apps he ticked, the list frozen at Connect, and where each row stands while it signs in.
    @State private var ticked: Set<String> = []
    @State private var frozen: [Integration]?
    @State private var rowStates: [String: AppsBox.Row.State] = [:]
    @State private var isAppsDone = false
    @State private var signIn: SignInAsk?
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
                if let step = asking ?? onboarding.next, put.contains(step) { controls(step).appears(Motion.arrives) }
                Color.clear.frame(height: .zero).id(Self.now)
                ForEach(onboarding.left, id: \.self) { step in leftRow(step) }
            }
            .onChange(of: turns.count) { Motion.animate { proxy.scrollTo(Self.now, anchor: .bottom) } }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task { await open() }
        .onChange(of: onboarding.next, initial: true) { putStep() }
        .onChange(of: pendantPairing) { paired() }
        .givesUpPairing(since: pairingSince, phase: { pendantPairing }, hasGivenUp: $hasGivenUp)
        .sheet(item: $signIn, onDismiss: { Task { await signedIn() } }) { ask in
            NetworkSignInSheet(ask: ask)
        }
    }

    // MARK: Turns

    @ViewBuilder private func turnView(_ turn: Turn) -> some View {
        switch turn {
        case .life(let words):
            MarkdownView(text: words)
                .font(.body15).foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                // Life's words land whole, from blur (the word-by-word ink is gone, 29 Nov).
                .arrives(after: 0)
        case .me(let words): HisAnswer(words: words)
        case .pendant:
            PendantPairingBox(
                name: "Your Omi", pairing: pendantPairing, battery: capture.status.batteryPercent?.value)
        case .apps: appsBox
        }
    }

    /// Where the newest turn ends: scrolled to as each turn lands.
    private static let now = "onboarding-now"

    /// The pills' ids (`onboarding-Later`), apart from the thread's own Later chips.
    private static func identify(_ answer: String) -> String? { AID.onboarding(answer) }

    private func say(_ words: String) { turns.append(.life(words)) }
    private func mine(_ words: String) { turns.append(.me(words)) }

    /// A step he left: an ask, counted, that asks it again on its tap.
    private func leftRow(_ step: OnboardingStep) -> some View {
        ThreadItemRow(
            title: step.leftTitle, state: .later, face: .symbol(symbol(of: step)), line: Onboarding.leftLine,
            canFold: false,
            toggle: {
                // Asked again, its words and its pills come back.
                put.remove(step)
                onboarding.ask(again: step)
            }
        ) { EmptyView() }
        .appears(Motion.arrives)
    }

    private func symbol(of step: OnboardingStep) -> String {
        switch step {
        case .notifications: "bell"
        case .location: "mappin"
        case .bluetooth: "dot.radiowaves.left.and.right"
        case .microphone: "mic"
        case .health: "heart"
        case .pendant: "circle.circle"
        case .messaging: "bubble.left.and.bubble.right"
        case .setupInterview: "text.bubble"
        }
    }

    // MARK: Steps

    /// Reads what iOS and Life answer, then says the two opening lines, once.
    private func open() async {
        await onboarding.refresh()
        if onboarding.record.answered.isEmpty, let step = onboarding.next, !put.contains(step) {
            let sources =
                life.integrations.value?.all.filter { $0.group == .sources && $0.isOn }.map(\.name) ?? []
            say(Onboarding.introduction(reading: sources))
            say(Onboarding.leaveAny)
        }
        isOpen = true
        putStep()
    }

    /// Puts the current step's line, once: the last permission answered is summed up before a step of another kind.
    private func putStep() {
        guard isOpen, asking == nil, let step = onboarding.next, !put.contains(step) else { return }
        if !step.isPermission, lastPut?.isPermission ?? true { say(Onboarding.allOnPhone) }
        say(step.why + " **" + step.question + "**")
        put.insert(step)
        lastPut = step
        if step == .messaging { turns.append(.apps) }
    }

    @ViewBuilder private func controls(_ step: OnboardingStep) -> some View {
        if step.isPermission {
            permission(step)
        } else if step == .pendant {
            pendantControls
        } else if step == .setupInterview {
            interview(step)
        }
        // The messaging step's controls are its box, put as a turn.
    }

    private func permission(_ step: OnboardingStep) -> some View {
        AnswerPills(
            answers: [step.later, step.answer], recommended: step.answer, hasLater: false, isOneRow: true,
            identify: Self.identify,
            say: { word in
                mine(word)
                guard word == step.answer else { return left(step) }
                asking = step
                Task {
                    await onboarding.allow(step)
                    if let thanks = step.thanks { say(thanks) }
                    onboarding.answer(step, isLeft: false)
                    asking = nil
                    putStep()
                }
            })
    }

    /// The setup interview: nothing to grant, so one quiet Later; his first words, in the field, answer it (`RootView`).
    private func interview(_ step: OnboardingStep) -> some View {
        AnswerPills(
            answers: [step.later], hasLater: false, isOneRow: true, identify: Self.identify,
            say: { word in
                mine(word)
                left(step)
            })
    }

    /// His Later, or Not now: the step waits with the rest, said once.
    private func left(_ step: OnboardingStep) {
        onboarding.answer(step, isLeft: true)
        guard !hasSaidWaits else { return }
        hasSaidWaits = true
        say(Onboarding.waits)
    }

    // MARK: The pendant

    private var pendantPairing: PendantPairing {
        let caughtUp = pairingSince.map { since in capture.lastCaughtUp.map { !($0 < since) } ?? false } ?? false
        return .of(connection: capture.shown.connection, hasCaughtUp: caughtUp, hasGivenUp: hasGivenUp)
    }

    @ViewBuilder private var pendantControls: some View {
        if asking != .pendant {
            AnswerPills(
                answers: [OnboardingStep.pendant.later, OnboardingStep.pendant.answer],
                recommended: OnboardingStep.pendant.answer, hasLater: false, isOneRow: true, identify: Self.identify,
                say: { word in
                    guard word == OnboardingStep.pendant.answer else {
                        mine(word)
                        return left(.pendant)
                    }
                    Task { await pairPendant() }
                })
        } else if case .failed = pendantPairing {
            AnswerPills(
                answers: ["Later", "Try again"], recommended: "Try again", hasLater: false, isOneRow: true,
                identify: Self.identify,
                say: { word in
                    mine(word)
                    guard word == "Try again" else {
                        asking = nil
                        left(.pendant)
                        return putStep()
                    }
                    Task { await startPairing() }
                })
        }
    }

    private func pairPendant() async {
        mine(OnboardingStep.pendant.answer)
        say(Onboarding.pressButton)
        turns.append(.pendant)
        asking = .pendant
        // iOS asks for Bluetooth when the central is built: his Allow here is what makes the phone ask.
        if onboarding.permissions.bluetooth == .notAsked { await onboarding.allow(.bluetooth) }
        await startPairing()
    }

    private func startPairing() async {
        pairingSince = .now
        hasGivenUp = false
        await capture.reconnect()
    }

    /// Its first sync since the wait began: paired, and the step is answered.
    private func paired() {
        guard asking == .pendant, pendantPairing == .paired else { return }
        onboarding.answer(.pendant, isLeft: false)
        say(Onboarding.keeps)
        pairingSince = nil
        hasGivenUp = false
        asking = nil
        putStep()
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
            rows: rows, buttonTitle: isAppsDone ? nil : ticked.isEmpty ? "Later" : "Connect", onTick: tick,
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
            mine("Later")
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
        signIn = SignInAsk(network: next.network ?? "", title: next.name)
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
