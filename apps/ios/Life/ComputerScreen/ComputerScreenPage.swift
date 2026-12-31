import LifeNavigation
import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI
import UIKit

/// His computer on his phone, over everything (a cover, `OutsideThread.computerScreen`): its screen as it is now, his
/// fingers as its mouse and the keyboard as its own. Opened for a card, it frames what the card is about, takes its Done,
/// and goes by itself once the card is over. Leaving, by Close or with the app, ends the view on the computer.
struct ComputerScreenPage: View {
    private static let pollEvery: Duration = .seconds(2)
    private static let scrimExtra: CGFloat = 24
    private static let maxScrimFraction: CGFloat = 0.30

    let close: () -> Void
    let answerRequest:
        @MainActor (AnswerRequest, @escaping @MainActor (ActionState<ActionProof>) -> Void) async -> ActionState<
            ActionProof
        >
    let refreshItems: @MainActor () async -> ReadOutcome
    /// The card as he last saw it here; nil: opened from Settings.
    let presentation: ComputerScreenPresentation?
    let savedCards: SavedCards
    let vaultAdditions: Int
    let now: @Sendable () -> Date
    @State private var view: ComputerScreenView
    @State private var picture = ComputerScreenPicture()
    @State private var hands: ComputerScreenHands
    @State private var focus: ComputerScreenFocus
    @State private var cardFill = ComputerScreenCardFill()
    @State private var bars = ComputerScreenFocusTransform.Bars()
    @State private var pageHeight: CGFloat = 0
    @State private var isAnswering = false
    @State private var failure: ComputerScreenDone.Failure?
    @State private var outcome: ComputerScreenOutcome.Words?
    @State private var isOutcomePresented = false
    @State private var canMoveOnByTap = false
    @State private var closeGate = ComputerScreenCloseGate()
    @Environment(ThreadRequests.self) private var cards
    @Environment(Toasts.self) private var toasts
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase

    nonisolated private struct LayoutMetrics: Equatable, Sendable {
        let bars: ComputerScreenFocusTransform.Bars
        let height: CGFloat
    }

    init(
        api: any LifeAPI,
        presentation: ComputerScreenPresentation?,
        savedCards: SavedCards,
        vaultAdditions: Int,
        now: @escaping @Sendable () -> Date,
        answerRequest:
            @escaping @MainActor (AnswerRequest, @escaping @MainActor (ActionState<ActionProof>) -> Void) async ->
            ActionState<ActionProof>,
        refreshItems: @escaping @MainActor () async -> ReadOutcome,
        close: @escaping () -> Void
    ) {
        self.close = close
        self.presentation = presentation
        self.savedCards = savedCards
        self.vaultAdditions = vaultAdditions
        self.now = now
        self.answerRequest = answerRequest
        self.refreshItems = refreshItems
        let view = ComputerScreenView(api: api)
        _view = State(initialValue: view)
        _hands = State(initialValue: ComputerScreenHands(view: view))
        _focus = State(initialValue: ComputerScreenFocus(presentation?.focus))
    }

    private func scrimHeight(for inset: CGFloat) -> CGFloat {
        let raw = inset + Self.scrimExtra
        return pageHeight > 0 ? min(raw, pageHeight * Self.maxScrimFraction) : raw
    }

    var body: some View {
        ZStack {
            Palette.bg.ignoresSafeArea()
            if outcome == nil {
                if let screen = view.screen, view.phase == .connecting || view.phase == .live {
                    let isLive = view.phase == .live
                    ComputerScreenSurface(
                        picture: picture, hands: hands, screen: screen, focus: focus,
                        // Typing, the picture already ends above the keys.
                        bars: .init(top: bars.top, bottom: hands.isTyping ? 0 : bars.bottom)
                    )
                    .ignoresSafeArea(edges: hands.isTyping ? [.top, .horizontal] : .all)
                    .opacity(isLive ? 1 : 0)
                    .allowsHitTesting(isLive)
                    .accessibilityHidden(!isLive)
                    .transition(.opacity.animation(Motion.leave))

                    if isLive {
                        VStack(spacing: 0) {
                            ComputerScreenScrim(edge: .top, height: scrimHeight(for: bars.top))
                            Spacer(minLength: 0)
                            if !hands.isTyping {
                                ComputerScreenScrim(edge: .bottom, height: scrimHeight(for: bars.bottom))
                            }
                        }
                        .ignoresSafeArea()
                        .transition(.opacity.animation(Motion.leave))
                    }
                }
                if view.phase != .live {
                    ComputerScreenNotice(phase: view.phase) { view.open() }
                        .transition(.opacity)
                }
            }
            if let outcome {
                ComputerScreenOutcome(
                    words: outcome,
                    isPresented: isOutcomePresented,
                    canMoveOnByTap: canMoveOnByTap,
                    moveOn: { moveOn() }
                )
            }
        }
        .motion(Motion.standard, value: view.phase)
        .motion(Motion.leave, value: outcome)
        .onGeometryChange(for: LayoutMetrics.self) {
            LayoutMetrics(
                bars: .init(top: $0.safeAreaInsets.top, bottom: $0.safeAreaInsets.bottom),
                height: $0.size.height + $0.safeAreaInsets.top + $0.safeAreaInsets.bottom)
        } action: {
            bars = $0.bars
            pageHeight = $0.height
        }
        .safeAreaBar(edge: .top) {
            if outcome == nil {
                top.transition(.opacity.animation(Motion.leave))
            }
        }
        .safeAreaBar(edge: .bottom) {
            if outcome == nil {
                bottom.transition(.opacity.animation(Motion.leave))
            }
        }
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
            if phase != .live {
                hands.isTyping = false
                cardFill.letGo()
            }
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
                    view: view, hands: hands, screen: screen, focus: focus, cardFill: cardFill,
                    savedCards: savedCards, vaultAdditions: vaultAdditions, now: now,
                    isForCard: presentation != nil)
            }
            if let presentation, !hands.isTyping, view.phase == .live || isAnswering || failure != nil {
                ComputerScreenDone(
                    label: presentation.done?.label, isNext: !view.canFillCard || cardFill.step == .filled,
                    isAnswering: isAnswering, failure: failure, answer: answer, viewCard: viewCard)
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
                if ThreadRequests.settles(by: request, as: state) { say(done.doneLabel) }
            }
            isAnswering = false
            guard outcome == nil else { return }
            // The card may have ended on its own meanwhile: that is what to say.
            if let ended = cards.askOnAMatter(presentation.cardRef)?.computerScreenEnd {
                end(ended)
                return
            }
            if case .failed(let why, _) = state {
                failure = .init(line: why.line(sends: false), canTryAgain: why.canTryAgain)
            } else {
                failure = .init(line: "Your answer didn’t go through.", canTryAgain: false)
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
        case .solved(let why): say("Solved", line: why)
        case .expired:
            toasts.post(
                Toast(mark: .clock, title: "Expired", detail: presentation?.title), about: .notice("computerCard"),
                stay: .seconds(4))
            moveOn(popUnderlyingCard: false)
        case .elsewhere: moveOn(popUnderlyingCard: false)
        }
    }

    /// Lets go of the computer and choreographs the drawn-tick confirmation before moving on.
    private func say(_ title: String, line: String? = nil) {
        guard outcome == nil else { return }
        hands.isTyping = false
        outcome = ComputerScreenOutcome.Words(title: title, line: line)
        leave()
    }

    private func leaveAfterOutcome() async {
        guard let outcome else { return }
        do {
            try await Task.sleep(for: ComputerScreenOutcomeTiming.leaveDelay)
            isOutcomePresented = true
            try await Task.sleep(for: ComputerScreenOutcomeTiming.tapUnlockFromPresented)
            canMoveOnByTap = true
            let total = ComputerScreenOutcomeTiming.holdDuration(
                hasReason: outcome.line != nil,
                isScreenReaderRunning: UIAccessibility.isVoiceOverRunning)
            let remaining = total - ComputerScreenOutcomeTiming.tapUnlockAfter
            if remaining > .zero {
                try await Task.sleep(for: remaining)
            }
            moveOn()
        } catch {
            return
        }
    }

    /// Single-close guard: pops the finished card page underneath when it matches, then closes the cover once.
    private func moveOn(popUnderlyingCard: Bool = true) {
        guard closeGate.take() else { return }
        if popUnderlyingCard, let ref = presentation?.cardRef {
            _ = door.dismissHiddenPages { page in
                isUnderlyingCard(page, ref: ref)
            }
        }
        close()
    }

    private func isUnderlyingCard(_ page: OutsideThread, ref: String) -> Bool {
        guard case .ask(let askPage) = page else { return false }
        let matches: (String) -> Bool = { candidate in
            candidate == ref || cards.latestRef(from: candidate) == ref
        }
        if let resolvedRef = cards.resolutions[askPage.id]?.ref, matches(resolvedRef) { return true }
        if cards.openRef(onTop: [askPage.id]) == ref { return true }
        switch askPage.kind {
        case .ref(let pageRef, _, _):
            return matches(pageRef)
        case .notification(_, let kept, _, _):
            guard let kept, let decoded = OwnerRequestNotification.decodeRequestForOwner(kept) else { return false }
            return matches(decoded.ref)
        case .evidence, .voices, .people:
            return false
        }
    }

    /// Tells the computer, given the few seconds iOS leaves an app that goes.
    private func leave() {
        cardFill.letGo()
        guard view.phase == .live || view.phase == .connecting else { return }
        let awake = Awake()
        awake.id = UIApplication.shared.beginBackgroundTask(withName: "computer screen end") { awake.end() }
        Task {
            await view.close()
            awake.end()
        }
    }
}
