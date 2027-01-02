import LifeNavigation
import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI
import UIKit

/// A page of Life's browser he finishes himself (a checkout, his bank's check), over everything
/// (`OutsideThread.browserTurn`), even while his computer is locked. The page stands between two bars, never under them.
/// Leaving, by Close or with the app, keeps the browser open: only his answer closes it.
struct BrowserTurnPage: View {
    typealias Answer =
        @MainActor (AnswerRequest, PairedLife?, @escaping @MainActor (ActionState<ActionProof>) -> Void) async ->
        ActionState<ActionProof>

    typealias Stream =
        @MainActor (BrowserTurn.Viewport, PairedLife, @escaping @Sendable (BrowserTurnStream.Heard) -> Void)
        async throws -> Void

    /// A page made for a phone stays one on a wide window.
    static let widest: CGFloat = 430
    private static let sideWidth: CGFloat = 200
    private static let lowest: CGFloat = 700
    private static let cardWordsStay: Duration = .seconds(4)
    private static let bankLine = "If you pressed Pay, check your bank before trying again."

    let presentation: BrowserTurnPresentation
    /// The Life the page was opened for: every look, card and answer goes there or nowhere.
    @State private var paired: PairedLife?
    let savedCards: BrowserTurnSavedCards
    let send: @MainActor (BrowserTurn.LookRequest, PairedLife) async throws -> BrowserTurn.Answer
    let stream: Stream
    let sendCard: @MainActor (BrowserTurn.CardWrite, PairedLife) async -> BrowserTurn.CardFillOutcome
    let answerRequest: Answer
    let close: () -> Void

    init(
        presentation: BrowserTurnPresentation,
        paired: PairedLife?,
        savedCards: BrowserTurnSavedCards,
        send: @escaping @MainActor (BrowserTurn.LookRequest, PairedLife) async throws -> BrowserTurn.Answer,
        stream: @escaping Stream,
        sendCard: @escaping @MainActor (BrowserTurn.CardWrite, PairedLife) async -> BrowserTurn.CardFillOutcome,
        answerRequest: @escaping Answer,
        close: @escaping () -> Void
    ) {
        self.presentation = presentation
        _paired = State(initialValue: paired)
        self.savedCards = savedCards
        self.send = send
        self.stream = stream
        self.sendCard = sendCard
        self.answerRequest = answerRequest
        self.close = close
    }

    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.hasTrailingSideBar) private var hasTrailingSideBar
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    @State private var turn = BrowserTurn.Flow()
    @State private var looks = BrowserTurnLooks()
    @State private var cardFill = BrowserTurnCardFill()
    @State private var viewport: BrowserTurn.Viewport?
    @State private var partsHeight: CGFloat = 0
    /// Where the keyboard's top stands in the window; nil: no keyboard.
    @State private var keyboardTop: CGFloat?
    @State private var isAnswering = false
    /// What his tap under the page came to, when it needs words: a refused answer stays, a word on his card goes by itself.
    @State private var failure: String?
    @State private var cardWords: String?
    @State private var outcome: ComputerScreenOutcome.Words?
    @State private var closeGate = ComputerScreenCloseGate()

    private var isOpen: Bool { looks.image != nil && turn.view != nil }
    private var isPopup: Bool { turn.view?.isPopup == true }
    private var isOver: Bool { !turn.isActive && !isAnswering }
    private var isFollowing: Bool {
        scenePhase == .active && viewport != nil && turn.isActive && !isAnswering && outcome == nil
    }
    /// What the page shows is his to see alone: another app, or the switcher, sees none of it. His own Face ID check
    /// covers nothing.
    private var isCovered: Bool { scenePhase != .active && cardFill.step != .filling }
    private var showsRailControls: Bool {
        outcome == nil && !isOver && !isCovered && (isAnswering || (turn.list == nil && turn.view?.dialog == nil))
    }

    var body: some View {
        ZStack {
            Palette.bg.ignoresSafeArea()
            if let outcome {
                ComputerScreenOutcome(words: outcome, moveOn: moveOn)
            } else if isOver {
                over.transition(.opacity)
            } else {
                page.transition(.opacity.animation(Motion.leave))
                if let list = turn.list, !isAnswering {
                    BrowserTurnList(
                        list: list, choose: { turn.select(index: $0) }, close: { turn.putInputAway() })
                } else if let dialog = turn.view?.dialog, !isAnswering {
                    BrowserTurnDialog(dialog: dialog, site: turn.view?.host ?? presentation.site) {
                        turn.dialog(accept: $0, promptText: $1)
                    }
                    .id(dialog.message)
                }
            }
            if isCovered { Palette.bg.ignoresSafeArea().accessibilityHidden(true) }
        }
        .motion(Motion.leave, value: outcome)
        .motion(Motion.standard, value: isOver)
        .motion(Motion.standard, value: turn.list == nil)
        .motion(Motion.standard, value: turn.view?.dialog)
        .task(id: isFollowing) {
            guard isFollowing, let paired else { return }
            await looks.follow(
                $turn, of: presentation.card, viewport: { viewport }, send: { try await send($0, paired) })
        }
        .onChange(of: turn.actions) { _, now in looks.giveWay(to: now) }
        // Closed with the page or the app, and opened again with it: the browser on his computer stays as it is.
        .task(id: isFollowing ? viewport : nil) {
            guard isFollowing, let paired, let viewport else { return }
            await looks.stream($turn) { try await stream(viewport, paired, $0) }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillChangeFrameNotification)) { note in
            keyboardTop = (note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect)?.minY
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            keyboardTop = nil
        }
        .onDisappear { cardFill.letGo() }
        .toolbar(hasTrailingSideBar && showsRailControls ? .visible : .hidden, for: .navigationBar)
        .toolbar {
            if hasTrailingSideBar, showsRailControls {
                if turn.view?.canGoBack == true {
                    RailBackItem(label: "Back", accessibilityID: AID.browserTurnBack, action: { turn.back() })
                }
                CloseItem(accessibilityID: AID.browserTurnClose, close: close)
            }
        }
        .ensuringNavigationStack()
    }

    // MARK: The page between its bars

    private var page: some View {
        GeometryReader { room in
            // The iPhone Duo on its side: wide, and too low for a page between two bars.
            let isSide = room.size.width >= Metrics.duoSplitMinWidth && room.size.height < Self.lowest
            let layout = isSide ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
            VStack(spacing: 0) {
                top
                layout {
                    picture.frame(maxWidth: Self.widest)
                    controls(isSide: isSide).frame(width: isSide ? Self.sideWidth : nil)
                }
            }
            .frame(maxWidth: isSide ? Self.widest + Self.sideWidth : Self.widest)
            .frame(maxWidth: .infinity)
        }
        // The keyboard covers the page and never resizes it: the site would lay itself out again under his fingers.
        .ignoresSafeArea(.keyboard)
    }

    private var top: some View {
        let canGoBack = turn.view?.canGoBack == true
        return HStack(spacing: Metrics.Spacing.s) {
            if !hasTrailingSideBar {
                InlineBackButton(
                    label: "Back",
                    markSize: Metrics.CompactTab.icon,
                    action: { turn.back() }
                )
                .opacity(canGoBack ? 1 : 0)
                .disabled(!canGoBack)
                .accessibilityHidden(!canGoBack)
                .accessibilityIdentifier(AID.browserTurnBack)
                .stands(as: "browserTurn.back")
            }
            address.frame(maxWidth: .infinity)
            if !hasTrailingSideBar {
                ComputerScreenKey(label: GlanceCopy.close, action: close) {
                    Glyph(.close, size: Metrics.CompactTab.icon)
                }
                .accessibilityIdentifier(AID.browserTurnClose)
                .stands(as: "browserTurn.close")
            }
        }
        .padding(.horizontal, Metrics.Spacing.m)
        .padding(.vertical, Metrics.Spacing.s)
        .motion(Motion.standard, value: canGoBack)
    }

    /// The page's real address, never the title it gives itself. A long one loses its start: its end says whose it is.
    private var address: some View {
        let site = turn.view?.host ?? ""
        return VStack(spacing: 0) {
            HStack(spacing: Metrics.Spacing.xs) {
                if turn.view?.isSecure == true { Glyph(.lock, size: 12).foregroundStyle(Palette.muted) }
                Text(site).font(.lineStrong).foregroundStyle(Palette.fg)
                    .lineLimit(2).truncationMode(.head).multilineTextAlignment(.center)
            }
            if isPopup { Text("New window").font(.meta).foregroundStyle(Palette.muted) }
        }
        .padding(.horizontal, Metrics.Spacing.m)
        .padding(.vertical, Metrics.Spacing.xs)
        .frame(minHeight: Metrics.tapTarget)
        .barGlass(in: .rect(cornerRadius: Metrics.tapTarget / 2))
        .stands(as: "browserTurn.address")
        .opacity(site.isEmpty ? 0 : 1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isPopup ? "\(site), new window" : site)
        .accessibilityHidden(site.isEmpty)
        .accessibilityIdentifier(AID.browserTurnSite)
    }

    private var picture: some View {
        GeometryReader { room in
            let keyboard = keyboardTop.map { min(max(room.frame(in: .global).maxY - $0, 0), room.size.height) } ?? 0
            let scale = room.size.height / max(turn.view?.height ?? 1, 1)
            let slide = turn.slide(covered: (keyboard + partsHeight) / scale) * scale
            ZStack(alignment: .bottom) {
                if let image = looks.image, let view = turn.view {
                    BrowserTurnPicture(
                        image: image, view: view, field: scenePhase == .active && !isAnswering ? turn.field : nil,
                        turn: $turn
                    )
                    .offset(y: -slide)
                    .motion(Motion.keyboard, value: slide)
                }
                veil
                notices.padding(.bottom, keyboard).motion(Motion.keyboard, value: keyboard)
            }
            .frame(width: room.size.width, height: room.size.height)
            .clipped()
            .onChange(of: room.size, initial: true) { _, size in
                viewport = .init(width: size.width, height: size.height)
                looks.lookNow()
            }
        }
        .stands(as: "browserTurn.picture")
        .motion(Motion.standard, value: isOpen)
        .motion(Motion.standard, value: looks.isSlow)
        .motion(Motion.standard, value: turn.said)
    }

    /// Over the last picture, which stays: out of reach, or still opening, or longer than usual.
    @ViewBuilder private var veil: some View {
        if turn.said != nil {
            VStack(spacing: Metrics.Spacing.m) {
                Text("Can’t reach your computer").font(.bodyStrong).foregroundStyle(Palette.fg)
                Button(PhoneCopy.tryAgain) { looks.tryAgain() }
                    .buttonStyle(.pill(.quiet, size: .compact, isBusy: looks.isTryingAgain, isCompactWidth: true))
            }
            .padding(Metrics.gutter)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.bg.opacity(Metrics.Opacity.underWords))
            .contentShape(.rect)
            .transition(.opacity)
        } else if !isOpen {
            VStack(spacing: Metrics.Spacing.m) {
                Spinner().foregroundStyle(Palette.fg)
                Text("Opening checkout").font(.line).foregroundStyle(Palette.muted)
            }
            .fadesIn(after: PageLoading.wait)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .combine)
            .transition(.opacity)
        } else if looks.isSlow {
            Spinner().foregroundStyle(Palette.fg)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Palette.bg.opacity(Metrics.Opacity.earlier))
                .allowsHitTesting(false)
                .transition(.opacity)
        }
    }

    /// Over the foot of the page, above the keyboard: what is left of his card to place, and why his answer was refused.
    /// Neither takes room from the page.
    private var notices: some View {
        VStack(spacing: Metrics.Spacing.xs) {
            if PhoneServices.keepsPaymentCards, !isPopup {
                BrowserTurnCardParts(fill: cardFill, sendFill: fillCard, say: sayOfCard)
                    .onGeometryChange(for: CGFloat.self) {
                        $0.size.height
                    } action: {
                        partsHeight = $0
                    }
                    .onDisappear { partsHeight = 0 }
            }
            if let words = failure ?? cardWords ?? turn.notLanded {
                Text(words).font(.line).foregroundStyle(Palette.fg)
                    .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
                    .frame(minHeight: Metrics.tapTarget)
                    // Solid: the site's own page is often white, and shows through glass.
                    .background(Palette.sheet, in: .rect(cornerRadius: Metrics.Radius.pill))
                    .accessibilityIdentifier(AID.browserTurnFailure)
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, Metrics.Spacing.s)
        .padding(.bottom, Metrics.Spacing.s)
        .motion(Motion.standard, value: failure ?? cardWords ?? turn.notLanded)
        .announces(turn.notLanded)
        .task(id: cardWords) {
            guard cardWords != nil else { return }
            do { try await Task.sleep(for: Self.cardWordsStay) } catch { return }
            cardWords = nil
        }
    }

    private func controls(isSide: Bool) -> some View {
        let isStacked = isSide || dynamicTypeSize.isAccessibilitySize
        let layout =
            isStacked
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.s)) : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
        return layout {
            Group {
                if isPopup {
                    Button("Close window") { turn.closeTab() }.buttonStyle(.pill(.quiet, size: .row))
                        .accessibilityIdentifier(AID.browserTurnCloseWindow)
                } else if PhoneServices.keepsPaymentCards {
                    BrowserTurnFillCard(
                        fill: cardFill, savedCards: savedCards,
                        isReady: turn.view?.canFillCard == true && turn.said == nil && !isAnswering, sendFill: fillCard,
                        say: sayOfCard)
                } else {
                    Text("Fill card works on your phone.").font(.line).foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity, minHeight: PillStyle.Size.row.rawValue)
                }
            }
            .stands(as: "browserTurn.fill")
            if let done = presentation.done {
                // Never cream: Life doesn't know that he paid. In the site's own window it is too early to say.
                Button(done.label, action: answer).buttonStyle(.pill(.quiet, size: .row, isBusy: isAnswering))
                    .disabled(isPopup)
                    .opacity(isPopup ? 0 : 1)
                    .accessibilityHidden(isPopup)
                    .accessibilityIdentifier(AID.browserTurnAnswer)
                    .stands(as: "browserTurn.answer")
            }
        }
        .padding(Metrics.Spacing.m)
        // Their room is kept while the page opens, so nothing moves when it does.
        .opacity(isOpen ? 1 : 0)
        .disabled(!isOpen)
        .motion(Motion.standard, value: isOpen)
        .motion(Motion.standard, value: isPopup)
    }

    /// The browser closed before he answered: what Life knows, and never whether he paid.
    private var over: some View {
        VStack(spacing: Metrics.Spacing.xl) {
            VStack(spacing: Metrics.Spacing.s) {
                Text(turn.endedOutcome == .timedOut ? "Checkout timed out" : "Checkout closed")
                    .font(.rowTitle).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
                Text(Self.bankLine).font(.line).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .multilineTextAlignment(.center)
            Button("Back to card", action: close).buttonStyle(.pill(.filled, isCompactWidth: true))
                .accessibilityIdentifier(AID.browserTurnBackToCard)
        }
        .padding(Metrics.gutter)
        .frame(maxWidth: Self.widest)
    }

    // MARK: What he does

    private func fillCard(_ parts: [BrowserTurn.CardPart], _ isTapped: Bool) async -> BrowserTurn.CardFillOutcome {
        guard let paired else { return .failed(MCPError.notPaired.reason) }
        defer { looks.lookNow() }
        return await sendCard(
            .init(
                ref: presentation.cardRef, cardVersion: presentation.cardVersion, parts: parts,
                isTapped: isTapped ? true : nil),
            paired)
    }

    private func sayOfCard(_ words: String) {
        (failure, cardWords) = (nil, words)
        AccessibilityNotification.Announcement(words).post()
    }

    /// The card's answer, sent now and never kept for later, so what he reads here is what happened.
    private func answer() {
        guard !isAnswering, !isPopup, let done = presentation.done, let request = presentation.card.answer(done)
        else { return }
        (isAnswering, failure, cardWords) = (true, nil, nil)
        Task {
            let state = await answerRequest(request, paired) { state in
                if ThreadRequests.settles(by: request, as: state), outcome == nil {
                    outcome = .init(title: presentation.doneTitle, line: "The browser is closed.")
                    cardFill.letGo()
                }
            }
            isAnswering = false
            guard outcome == nil else { return }
            failure =
                if case .failed(let why, _) = state { why.line(sends: false) } else { "Your answer didn’t go through." }
        }
    }

    private func moveOn() {
        guard closeGate.take() else { return }
        door.dismissCard(presentation.cardRef, in: cards)
        close()
    }
}
