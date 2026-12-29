import LifeOnboarding
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The phone's setup, outside the thread: pairing, then one day from its night to its evening, each page switching one
/// moment on, then the day played back. The background, the sun's track and the way back stay; each page leaves part by
/// part before the next arrives. What is asked comes from `SetupWalk` alone: nothing done or answered is asked again.
struct OnboardingFlowView: View {
    @Environment(LifeStore.self) private var life
    @Environment(CaptureStore.self) private var capture
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase

    @State private var hasStarted = false
    /// Back after a close: where to go on waits for what the computer and iPhone say now.
    @State private var isResuming = false
    @State private var showsIntro = false
    /// The pages of this sitting, for the way back.
    @State private var visited: [SetupPage] = []
    /// He came from the day at the end to set one thing up: it goes back there.
    @State private var isFromDay = false
    /// The day plays once a sitting, however often he goes back into it to set one thing up.
    @State private var hasPlayedDay = false
    @State private var resumeTask: Task<Void, Never>?

    private var flow: OnboardingFlowMachine { onboarding.flow }
    private var isUpdatingPendant: Bool { capture.omiUpdate.state.isRunning }

    var body: some View {
        let walk = onboarding.walk
        ZStack {
            Palette.bg.ignoresSafeArea()
            OnboardingAmbientGlow()
            if isResuming {
                Glyph(.life, size: Metrics.Chat.rowFace).foregroundStyle(Palette.fg).transition(Motion.fade)
            } else {
                VStack(spacing: Metrics.Spacing.zero) {
                    topBar(walk)
                    stage(walk)
                        .environment(\.dayPresence, DayPresence(isShown: flow.isVisible, direction: flow.direction))
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
                .padding(.bottom, Metrics.Spacing.s)
            }
        }
        // The computer's own steps play theirs (`FinishAtComputer`).
        .haptic(.success, trigger: walk) { was, now in
            SetupPage.phonePages.contains { now.lights($0, since: was) }
        }
        .onAppear(perform: start)
        .task { await onboarding.refresh() }
        .onChange(of: scenePhase) {
            if scenePhase == .active { reread() }
        }
        // A sheet of his closed: what he did there counts now.
        .onChange(of: door.shown.isEmpty) { _, isEmpty in if isEmpty { reread() } }
        // Its pairing was taken away at the computer: setup starts from the code again (`resume` sees to its own).
        .onChange(of: life.isPaired) { _, isPaired in
            guard !isPaired, !isResuming else { return }
            flow.transition(to: .pair, direction: -1) {
                (visited, showsIntro, isFromDay) = ([], false, false)
                life.pairOffer = nil
            }
        }
        .onChange(of: flow.stage) { onboarding.reporter.shown(flow.stage) }
        .onDisappear {
            resumeTask?.cancel()
            resumeTask = nil
            capture.leavePairing()
            flow.cancel()
        }
    }

    // MARK: What stays

    private func topBar(_ walk: SetupWalk) -> some View {
        ZStack {
            if case .page(let page) = flow.stage, !isFromDay {
                DayTrack(page: page, pages: walk.phoneDayPages).transition(Motion.fade)
            }
            HStack {
                if canGoBack {
                    Button(action: goBack) {
                        Glyph(.back, size: Metrics.Spacing.xl).foregroundStyle(Palette.fg)
                            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                            .glassEffect(.bar.interactive(), in: .circle)
                            .contentShape(.circle)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(GlanceCopy.back)
                    .transition(Motion.fade)
                }
                Spacer(minLength: 0)
                if case .page(let page) = flow.stage, canLeave(page, walk) {
                    QuietChip(title: UICopy.later) { leave(page, .later) }
                        .accessibilityIdentifier(AID.dayLater)
                        .transition(Motion.fade)
                }
            }
            .allowsHitTesting(!flow.isTransitioning)
        }
        .frame(height: Metrics.tapTarget)
        .padding(.horizontal, Metrics.gutter)
        .padding(.vertical, Metrics.Spacing.s)
        .frame(maxWidth: Metrics.Day.column)
        .motion(Motion.onboardingStep, value: flow.stage)
        .motion(Motion.standard, value: canGoBack)
    }

    private var canGoBack: Bool {
        guard case .page = flow.stage, !isUpdatingPendant else { return false }
        return isFromDay || visited.count > 1
    }

    /// Pages with their own "Not now" button hide the duplicate top-right Later chip, and an active update has none.
    private func canLeave(_ page: SetupPage, _ walk: SetupWalk) -> Bool {
        (![.health, .notifications, .place, .recordingPrivacy].contains(page) || onboarding.wasNotAsked(page))
            && walk.standing(page) != .lit && !isUpdatingPendant
    }

    @ViewBuilder private func stage(_ walk: SetupWalk) -> some View {
        switch flow.stage {
        case .pair:
            if showsIntro { DayIntro(start: begin) } else { PairingStart(onConnected: connected, life: life) }
        case .page(let page):
            pageView(page, walk).id(page)
        case .day:
            DayFinale(walk: walk, hasPlayed: $hasPlayedDay, setUp: setUp, finish: finish)
                .onChange(of: walk.hasUnresolvedHostVoiceOrPendant) { wasUnresolved, isUnresolved in
                    // The computer answered late while on the finale: advance to any newly opened pendant/voice/privacy step.
                    if wasUnresolved, !isUnresolved, walk.next(after: visited.last, later: onboarding.later) != nil {
                        advance(from: visited.last)
                    }
                }
        }
    }

    @ViewBuilder private func pageView(_ page: SetupPage, _ walk: SetupWalk) -> some View {
        let isLit = walk.standing(page) == .lit
        let leave = { (how: DayLeave) in self.leave(page, how) }
        switch page {
        case .awake:
            ComputerMomentPage(
                words: .init(
                    title: "Keep your computer awake",
                    lead: "Choose when your computer stays awake so Life can work at night.",
                    done: "Sleep settings saved", doneLead: "You can change this in Computer sleep."),
                step: "power", isLit: isLit, leave: leave
            ) { _ in NightPicture(isAwake: true) }
        case .backup: BackupPage(isLit: isLit, leave: leave)
        case .past: PastPage(isLit: isLit, leave: leave)
        case .answers:
            ComputerMomentPage(
                words: .init(
                    title: "Let Life answer you",
                    lead: "Use the plan you already pay for.\nSign in right here.",
                    done: "Life can answer you", doneLead: "Ask it anything, out loud or in writing."),
                step: "agents", isLit: isLit, leave: leave
            ) { AnswerPicture(isAnswered: $0) }
        case .google:
            ComputerMomentPage(
                words: .init(
                    title: "Mail that becomes a plan",
                    lead: "Life reads Gmail and your calendar.\nIt drafts, you send.",
                    done: "Mail and calendar are in", doneLead: "Plans show up by themselves."),
                step: "google", isLit: isLit, leave: leave
            ) { _ in MailPicture() }
        case .health: SleepPage(isLit: isLit, leave: leave)
        case .notifications: AlertsPage(isLit: isLit, leave: leave)
        case .place: PlacePage(isLit: isLit, leave: leave)
        case .pendant: DayPendantPage(isLit: isLit, leave: leave)
        case .voice: VoicePage(walk: walk, isLit: isLit, leave: leave)
        case .recordingPrivacy: DayRecordingPrivacy(leave: leave)
        case .chats: ChatsPage(walk: walk, isLit: isLit, leave: leave)
        case .plate: EmptyView()
        }
    }

    // MARK: The way through

    private func start() {
        guard !hasStarted else { return }
        hasStarted = true
        // A phone that finished setup and only pairs again keeps what it said no to.
        if onboarding.record.showsFlow { onboarding.change { $0.leaveSkippedForLater() } }
        if !life.isPaired || life.pairOffer?.isFirst == true {
            flow.reset(to: .pair)
        } else if let page = onboarding.record.page.flatMap(SetupPage.init) {
            isResuming = true
            resumeTask?.cancel()
            resumeTask = Task {
                await resume(at: page)
                guard !Task.isCancelled else { return }
                await reveal()
            }
            return
        } else {
            showsIntro = true
            flow.reset(to: .pair)
        }
        onboarding.reporter.shown(flow.stage)
        Task { await reveal() }
    }

    private func reveal() async { if await flow.pause(.initialReveal) { flow.isVisible = true } }

    /// Back where the app was closed, or on what is left since: wait briefly for local permission reads only.
    /// Saved host cursors are ignored so resume stays phone-only.
    private func resume(at page: SetupPage) async {
        for _ in 0..<20 where !onboarding.canPlaceWalk {
            do { try await Task.sleep(for: .milliseconds(100)) } catch { return }
        }
        guard !Task.isCancelled else { return }
        if !life.isPaired {
            flow.reset(to: .pair)
        } else if page.isPhonePage, onboarding.walk.standing(page) == .open, !onboarding.later.contains(page) {
            visited = [page]
            flow.reset(to: .page(page))
        } else {
            flow.reset(to: stage(after: page.isPhonePage ? page : nil))
        }
        Motion.animate(Motion.onboardingStep) { isResuming = false }
    }

    private func begin() {
        onboarding.reporter.left(.pair, isSkipped: false)
        advance(from: nil)
    }

    private func connected() {
        // The end-to-end flows and a re-pairing have no setup after it.
        guard onboarding.record.showsFlow else {
            life.pairOffer = nil
            return
        }
        flow.transition(to: .pair, direction: 1) {
            showsIntro = true
            life.pairOffer = nil
        }
    }

    private func stage(after page: SetupPage?) -> OnboardingStage {
        guard let next = onboarding.walk.next(after: page, later: onboarding.later) else { return .day }
        visited.append(next)
        onboarding.stands(on: next)
        return .page(next)
    }

    private func advance(from page: SetupPage?) {
        flow.whenSettled { flow.transition(to: stage(after: page), direction: 1) { showsIntro = false } }
    }

    private func leave(_ page: SetupPage, _ how: DayLeave) {
        flow.whenSettled {
            if how == .later { onboarding.leaves(page) }
            onboarding.reporter.left(.page(page), isSkipped: how == .later)
            guard !isFromDay else { return backToDay(1) }
            flow.transition(to: stage(after: page), direction: 1)
        }
    }

    private func goBack() {
        guard !isFromDay else {
            backToDay(-1)
            return
        }
        visited.removeLast()
        guard let page = visited.last else { return }
        onboarding.stands(on: page)
        flow.transition(to: .page(page), direction: -1)
    }

    private func backToDay(_ direction: Int) {
        flow.transition(to: .day, direction: direction) { isFromDay = false }
    }

    private func setUp(_ page: SetupPage) {
        flow.whenSettled { flow.transition(to: .page(page), direction: 1) { isFromDay = true } }
    }

    private func finish() {
        onboarding.reporter.left(.day, isSkipped: false)
        onboarding.completeFlow()
    }

    private func reread() {
        guard life.isPaired else { return }
        Task {
            async let phone: Void = onboarding.refresh()
            async let computer: Void = onboarding.rereadComputer()
            _ = await (phone, computer)
        }
    }
}
