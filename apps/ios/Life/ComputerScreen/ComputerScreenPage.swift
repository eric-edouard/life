import LifeNavigation
import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import SwiftUI
import UIKit

/// His computer on his phone, over everything (a cover, `OutsideThread.computerScreen`): its screen as it is now, his
/// fingers as its mouse and the keyboard as its own. Opened for a card, it frames what the card is about, takes its Done,
/// and goes by itself once the card is over. Leaving, by Close or with the app, ends the view on the computer.
struct ComputerScreenPage: View {
    private static let pollEvery: Duration = .seconds(2)

    let close: () -> Void
    let answerRequest:
        @MainActor (AnswerRequest, @escaping @MainActor (ActionState<ActionProof>) -> Void) async -> ActionState<
            ActionProof
        >
    let refreshItems: @MainActor () async -> RefreshResult
    /// The card as he last saw it here; nil: opened from Settings.
    @State private var presentation: ComputerScreenPresentation?
    @State private var view: ComputerScreenView
    @State private var picture = ComputerScreenPicture()
    @State private var hands: ComputerScreenHands
    @State private var focus: ComputerScreenFocus
    @State private var bars = ComputerScreenFocusTransform.Bars()
    @State private var isAnswering = false
    @State private var failure: String?
    @State private var outcome: Outcome?
    @Environment(ThreadRequests.self) private var cards
    @Environment(Toasts.self) private var toasts
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase

    /// What it says before it goes, and for how long.
    private struct Outcome: Equatable {
        let words: ComputerScreenOutcome.Words
        let stay: Duration
    }

    init(
        api: any LifeAPI,
        presentation: ComputerScreenPresentation?,
        answerRequest:
            @escaping @MainActor (AnswerRequest, @escaping @MainActor (ActionState<ActionProof>) -> Void) async ->
            ActionState<ActionProof>,
        refreshItems: @escaping @MainActor () async -> RefreshResult,
        close: @escaping () -> Void
    ) {
        self.close = close
        self.answerRequest = answerRequest
        self.refreshItems = refreshItems
        let view = ComputerScreenView(api: api)
        _presentation = State(initialValue: presentation)
        _view = State(initialValue: view)
        _hands = State(initialValue: ComputerScreenHands(view: view))
        _focus = State(initialValue: ComputerScreenFocus(presentation?.focus))
    }

    var body: some View {
        ZStack {
            Palette.bg.ignoresSafeArea()
            if let outcome {
                ComputerScreenOutcome(words: outcome.words)
                    .transition(.opacity)
            } else if view.phase == .live, let screen = view.screen {
                ComputerScreenSurface(
                    picture: picture, hands: hands, screen: screen, focus: focus,
                    // Typing, the picture already ends above the keys.
                    bars: .init(top: bars.top, bottom: hands.isTyping ? 0 : bars.bottom)
                )
                .ignoresSafeArea(edges: hands.isTyping ? [.top, .horizontal] : .all)
                .transition(.opacity)
            } else {
                ComputerScreenNotice(phase: view.phase) { view.open() }
                    .transition(.opacity)
            }
        }
        .motion(Motion.standard, value: view.phase)
        .motion(Motion.standard, value: outcome)
        .onGeometryChange(for: ComputerScreenFocusTransform.Bars.self) {
            .init(top: $0.safeAreaInsets.top, bottom: $0.safeAreaInsets.bottom)
        } action: {
            bars = $0
        }
        .safeAreaBar(edge: .top) { top }
        .safeAreaBar(edge: .bottom) { if outcome == nil { bottom } }
        .task {
            view.draw = { picture.draw($0) }
            view.open()
        }
        .task(id: isFollowingCard) { await followCard() }
        .task(id: outcome) { await leaveAfterOutcome() }
        .onChange(of: view.screen) { _, screen in if let screen { focus.saw(screen) } }
        .onChange(of: view.phase) { _, phase in
            // A screen he only watches is still in use.
            UIApplication.shared.isIdleTimerDisabled = phase == .live
            if phase != .live { hands.isTyping = false }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { leave() }
        }
        .onDisappear {
            UIApplication.shared.isIdleTimerDisabled = false
            leave()
        }
    }

    private var top: some View {
        HStack(spacing: Metrics.Spacing.s) {
            if let presentation, outcome == nil {
                ComputerScreenCardBar(title: presentation.title, viewCard: viewCard)
            }
            Spacer(minLength: 0)
            ComputerScreenKey(label: GlanceCopy.close, action: close) { Glyph(.close, size: Metrics.CompactTab.icon) }
                .accessibilityIdentifier(AID.computerScreenClose)
        }
        .padding(.horizontal, Metrics.Spacing.l)
    }

    private var bottom: some View {
        VStack(spacing: Metrics.Spacing.xs) {
            if view.phase == .live, let screen = view.screen {
                ComputerScreenKeys(
                    view: view, hands: hands, screen: screen, focus: focus, isForCard: presentation != nil)
            }
            if let presentation, !hands.isTyping, view.phase == .live || isAnswering || failure != nil {
                ComputerScreenDone(
                    label: presentation.done?.label, isAnswering: isAnswering, failure: failure, answer: answer,
                    viewCard: viewCard)
            }
        }
    }

    // MARK: Its card

    /// Its page: under this cover when he came from it, else opened in its place.
    private func viewCard() {
        guard let presentation else { return }
        if cards.openRef(onTop: door.askPages) == presentation.cardRef {
            close()
        } else {
            door.openAsk(.ref(presentation.cardRef), zoom: .system)
        }
    }

    /// Done: the card's answer, sent now and never kept for later, so what he reads here is what happened.
    private func answer() {
        guard !isAnswering, outcome == nil, let presentation, let done = presentation.done,
            let request = presentation.card.answer(done)
        else { return }
        (isAnswering, failure) = (true, nil)
        Task {
            let state = await answerRequest(request) { state in
                // At once, before Life's cards are read again.
                if ThreadRequests.settles(by: request, as: state) { say(done.doneLabel, stay: .seconds(1)) }
            }
            isAnswering = false
            guard outcome == nil else { return }
            // The card may have ended on its own meanwhile: that is what to say.
            if let ended = cards.askOnAMatter(presentation.cardRef)?.computerScreenEnd {
                end(ended)
                return
            }
            failure =
                if case .failed(let why, _) = state { why.line(sends: false) } else {
                    "Your answer didn’t go through."
                }
            // Trying again answers the card as it is now, which the bar then shows.
            if let card = cards.askOnAMatter(presentation.cardRef)?.requestForOwner, card != presentation.card {
                self.presentation = ComputerScreenPresentation(card: card)
            }
        }
    }

    private var isFollowingCard: Bool { presentation != nil && outcome == nil && scenePhase == .active }

    /// Looks at the card every 2 s while he is here: its agent takes it back once it sees the step done.
    private func followCard() async {
        guard isFollowingCard, let ref = presentation?.cardRef else { return }
        while !Task.isCancelled {
            let read = await refreshItems()
            guard !Task.isCancelled else { return }
            // His own answer says how it went.
            if !isAnswering, outcome == nil {
                let card = cards.askOnAMatter(ref)
                if let ended = card?.computerScreenEnd {
                    end(ended)
                    return
                }
                if card == nil, read == .succeeded {
                    end(.elsewhere)
                    return
                }
            }
            do { try await Task.sleep(for: Self.pollEvery) } catch { return }
        }
    }

    private func end(_ ended: ComputerScreenCardEnd) {
        switch ended {
        case .solved(let why): say("Solved", line: why, stay: .seconds(1.2))
        case .expired:
            toasts.post(
                Toast(mark: .clock, title: "Expired", detail: presentation?.title), about: .notice("computerCard"),
                stay: .seconds(4))
            close()
        case .elsewhere: close()
        }
    }

    /// Lets go of the computer and says how it ended, for a moment.
    private func say(_ title: String, line: String? = nil, stay: Duration) {
        guard outcome == nil else { return }
        outcome = Outcome(words: .init(title: title, line: line), stay: stay)
        leave()
    }

    private func leaveAfterOutcome() async {
        guard let outcome else { return }
        do { try await Task.sleep(for: outcome.stay) } catch { return }
        close()
    }

    /// Tells the computer, given the few seconds iOS leaves an app that goes.
    private func leave() {
        guard view.phase == .live || view.phase == .connecting else { return }
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "computer screen end") { awake.end() }
        Task {
            await view.close()
            awake.end()
        }
    }
}
