import AVFoundation
import Capture
import Incidents
import LifeConnector
import LifeUI
import MacLink
import PendantProtocol
import ServerAPI
import SwiftUI

/// Single continuous cinematic onboarding stage outside the chat thread:
/// Pair with Mac -> Notifications -> Your pendant -> Location -> Microphone -> Apple Health -> You're all set -> Thread.
/// Never pushes screens right-to-left: background, calm top mist, top bar, and airy floating footer stay anchored while
/// step elements exit cleanly to invisible, swap, and glide in with staggered motion-design timing.
struct OnboardingFlowView: View {
    enum Stage: Equatable {
        case pair
        case access(PhoneAccess)
        case allSet
    }

    /// True when launched from the `#if DEV_VARIANT` replay control on an already-paired phone.
    var isDevReplay: Bool = false
    var onFinished: () -> Void

    @Environment(LifeStore.self) var life
    @Environment(SyncStore.self) var sync
    @Environment(CaptureStore.self) private var capture
    @Environment(OnboardingStore.self) var onboarding
    @Environment(OutsideThreadDoor.self) var door
    @Environment(\.scenePhase) private var scenePhase

    /// Latched on entry so the stage sequence never mutates mid-flow when pairing completes or a permission is granted.
    @State private var startedWithPair: Bool?
    @State private var flowSteps: [PhoneAccess]?
    @State var currentStage: Stage = .pair
    @State var stageVisible = false
    @State var transitionDirection = 1
    @State private var isTransitioning = false
    @State private var didStartEntry = false

    /// Per-step primary button state (`.idle` -> `.loading` -> `.approved`).
    @State private var stepStates: [PhoneAccess: ActionPillState] = [:]
    /// Accesses currently awaiting an OS permission prompt or pendant discovery so `scenePhase` never double-triggers.
    @State private var inFlightAccesses: Set<PhoneAccess> = []
    /// Delayed auto-advance after approval; cancelled immediately on `goBack()`, stage transition, or disappear.
    @State private var pendingAdvanceTask: Task<Void, Never>?
    /// Real pendant discovery tracking when pairing outside dev replay.
    @State private var pairingSince: Date?
    @State private var hasGivenUp = false
    /// Per-step option picks (`Notifications` Focus mode, `Pendant` model).
    @State private var picks: [PhoneAccess: Int] = [:]
    /// Whether optional details are expanded on Notifications.
    @State private var detailsOpen: Set<PhoneAccess> = []

    /// Pairing stage state.
    @State var inlineScanError: String?
    @State var cameraAuth = AVCaptureDevice.authorizationStatus(for: .video)
    @State var pairButtonState: ActionPillState = .idle
    @State var pairCardVisible = true
    @State var pairAutoAdvanceTask: Task<Void, Never>?
    /// Simulated pairing state in `DEV_VARIANT` so the owner can step through the full flow cleanly.
    @State var devPairPhase: DevPairPhase = .waiting
    @State var devPairPassedChecks = 0

    enum DevPairPhase: Equatable { case waiting, confirming, pairing, paired }

    var isSimulatingPair: Bool {
        #if DEV_VARIANT
            return devPairPhase != .waiting
        #else
            return false
        #endif
    }

    private var includesPair: Bool {
        startedWithPair ?? (isDevReplay || !life.isPaired || life.pairOffer?.isFirst == true)
    }

    var permissionSteps: [PhoneAccess] {
        if let flowSteps { return flowSteps }
        if isDevReplay || isSimulatingPair { return OnboardingStore.activeAccesses }
        return onboarding.pendingAccesses
    }

    private var pendantPairing: PendantPairing {
        let caughtUp = pairingSince.map { since in capture.lastCaughtUp.map { !($0 < since) } ?? false } ?? false
        return .of(connection: capture.shown.connection, hasCaughtUp: caughtUp, hasGivenUp: hasGivenUp)
    }

    private var totalSteps: Int {
        (includesPair ? 1 : 0) + permissionSteps.count
    }

    /// None while a pairing is confirmed and runs: that screen moves on by itself, and a re-pairing has no steps after it.
    private var currentProgressIndex: Int? {
        switch currentStage {
        case .pair: isWaitingForQR ? 0 : nil
        case .access(let access):
            (permissionSteps.firstIndex(of: access) ?? 0) + (includesPair ? 1 : 0)
        case .allSet: nil
        }
    }

    /// Back button appears on permission steps after the first (never on Pair, first post-pair step, or You're all set).
    private var canGoBack: Bool {
        guard case .access(let access) = currentStage, let idx = permissionSteps.firstIndex(of: access) else {
            return false
        }
        return idx > 0
    }

    var body: some View {
        ZStack {
            Palette.bg.ignoresSafeArea()
            OnboardingAmbientGlow()

            ScrollView {
                stageBody
                    .padding(.horizontal, Metrics.gutter)
                    .padding(.top, currentStage == .allSet ? Metrics.Spacing.xxl : Metrics.Spacing.xl)
                    .padding(.bottom, Metrics.Spacing.xxl)
                    .frame(maxWidth: .infinity)
            }
            .scrollIndicators(.hidden)
            .scrollEdgeEffectStyle(.soft, for: .vertical)
            .safeAreaBar(edge: .top, spacing: 0) {
                topBar
                    .padding(.horizontal, Metrics.gutter)
                    .padding(.vertical, Metrics.Spacing.s)
            }
            .safeAreaBar(edge: .bottom, spacing: 0) {
                stageFooter
                    .padding(.horizontal, Metrics.gutter)
                    .padding(.top, Metrics.Spacing.m)
                    .padding(.bottom, Metrics.Spacing.l)
                    .stageElement(isPresented: stageVisible, order: 3, direction: transitionDirection)
            }
        }
        .onAppear {
            initializeFlowIfNeeded()
        }
        .task {
            await onboarding.refresh()
            latchFlowStepsIfNeeded()
            cameraAuth = AVCaptureDevice.authorizationStatus(for: .video)
        }
        .onChange(of: scenePhase) {
            guard scenePhase == .active else { return }
            cameraAuth = AVCaptureDevice.authorizationStatus(for: .video)
            Task { await handleReturnFromSettings() }
        }
        .onChange(of: pendantPairing) {
            guard !(isDevReplay || isSimulatingPair) else { return }
            if pendantPairing == .paired {
                pairingSince = nil
                inFlightAccesses.remove(.pendant)
                if currentStage == .access(.pendant), stepStates[.pendant] != .approved {
                    scheduleCelebrateAndAdvance(.pendant)
                }
            } else if case .failed = pendantPairing {
                inFlightAccesses.remove(.pendant)
                Motion.animate(Motion.standard) { stepStates[.pendant] = .idle }
            }
        }
        .givesUpPairing(since: pairingSince, phase: { pendantPairing }, hasGivenUp: $hasGivenUp)
        .onDisappear {
            pairAutoAdvanceTask?.cancel()
            pendingAdvanceTask?.cancel()
        }
    }

    // MARK: - Persistent Top Chrome (Native Liquid Glass Back Circle + Steady Progress Dots)

    private var topBar: some View {
        ZStack {
            if let index = currentProgressIndex {
                OnboardingProgressIndicator(currentIndex: index, totalCount: totalSteps)
                    .transition(.opacity)
            }

            HStack {
                if canGoBack {
                    Button(action: goBack) {
                        Glyph(.back, size: 24)
                            .foregroundStyle(Palette.fg)
                            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                            .glassEffect(.regular.interactive(), in: .circle)
                            .contentShape(.circle)
                    }
                    .buttonStyle(.plain)
                    .disabled(isTransitioning)
                    .accessibilityLabel("Back")
                    .transition(.opacity.combined(with: .scale(scale: 0.88)))
                }

                Spacer(minLength: 0)

                #if DEV_VARIANT
                    if isDevReplay {
                        Button(action: finishFlow) {
                            Glyph(.close, size: 15)
                                .foregroundStyle(Palette.fg)
                                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                                .contentShape(.circle)
                        }
                        .buttonStyle(.glass)
                        .buttonBorderShape(.circle)
                        .accessibilityLabel("Exit onboarding preview")
                    }
                #endif
            }
        }
        .frame(height: Metrics.tapTarget)
        .motion(Motion.standard, value: canGoBack)
        .motion(Motion.standard, value: currentProgressIndex)
    }

    // MARK: - Stage Body & Footer Routing

    @ViewBuilder private var stageBody: some View {
        switch currentStage {
        case .pair:
            pairBodyContent
        case .access(let access):
            accessBodyContent(access)
        case .allSet:
            allSetBodyContent
        }
    }

    @ViewBuilder private var stageFooter: some View {
        switch currentStage {
        case .pair:
            pairFooter
        case .access(let access):
            let state = stepStates[access] ?? .idle
            let status = onboarding.status(access)
            let needsSettings =
                !(isDevReplay || isSimulatingPair) && (PhoneAccess.needsSettings(status) || status == .half)
            accessFooter(access, state: state, needsSettings: needsSettings)
        case .allSet:
            OnboardingActionButton(title: "Open Life", action: finishFlow)
        }
    }

    // MARK: - Steps 1..5: Dedicated Permission Steps on the Same Continuous Stage

    private func accessBodyContent(_ access: PhoneAccess) -> some View {
        let isExpanded = detailsOpen.contains(access)
        return VStack(alignment: .center, spacing: Metrics.Spacing.xl) {
            VStack(alignment: .center, spacing: Metrics.Spacing.l) {
                OnboardingHeroMark(
                    kind: .access(access),
                    pendantShapeIndex: pick(.pendant)
                )
                .stageElement(isPresented: stageVisible, order: 0, direction: transitionDirection)

                VStack(alignment: .center, spacing: Metrics.Spacing.s) {
                    Text(access.setupTitle)
                        .font(.onboardingTitle)
                        .foregroundStyle(Palette.fg)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(access.setupLead)
                        .font(.onboardingLead)
                        .foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center)
                        .lineSpacing(3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .stageElement(isPresented: stageVisible, order: 1, direction: transitionDirection)
            }

            accessCenterContent(access, isExpanded: isExpanded)
                .stageElement(isPresented: stageVisible, order: 2, direction: transitionDirection)
        }
        .frame(maxWidth: .infinity)
        .motion(Motion.onboardingStep, value: isExpanded)
        .motion(Motion.onboardingStep, value: pick(access))
    }

    @ViewBuilder private func accessCenterContent(_ access: PhoneAccess, isExpanded: Bool) -> some View {
        VStack(alignment: .center, spacing: Metrics.Spacing.l) {
            if access == .pendant {
                // Clean 3-option picker alone — no distracting example block.
                pendantOptionsList
                if !(isDevReplay || isSimulatingPair), pairingSince != nil || hasGivenUp,
                    onboarding.status(.pendant) != .allowed
                {
                    let name = PhoneAccess.pendant.choices?.options[pick(.pendant)].title ?? "pendant"
                    PendantPairingBox(name: "Your \(name)", pairing: pendantPairing, battery: nil)
                        .appears(Motion.arrives)
                }
            } else {
                OnboardingCompactPreview(access: access)

                if access == .location {
                    Text("iPhone asks twice. Tap “Allow While Using App”,\nthen “Change to Always Allow”.")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center)
                        .lineSpacing(3)
                        .fixedSize(horizontal: false, vertical: true)
                }

                // Options toggle shown only for Notifications (hidden on Location & Pendant).
                if access == .notifications, let choices = access.choices {
                    Button {
                        Motion.animate(Motion.onboardingStep) {
                            if isExpanded { detailsOpen.remove(access) } else { detailsOpen.insert(access) }
                        }
                    } label: {
                        HStack(spacing: Metrics.Spacing.xs) {
                            Text(isExpanded ? "Hide options" : "Options")
                            Glyph(.fold, size: 12).rotationEffect(.degrees(isExpanded ? 0 : 180))
                        }
                        .font(.heading)
                        .foregroundStyle(Palette.muted)
                        .frame(maxWidth: .infinity, alignment: .center)
                        .frame(minHeight: Metrics.tapTarget)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)

                    if isExpanded {
                        VStack(spacing: Metrics.Spacing.s) {
                            ForEach(Array(choices.options.enumerated()), id: \.offset) { idx, option in
                                OnboardingOptionCard(
                                    title: option.title,
                                    subtitle: option.line,
                                    isSelected: pick(access) == idx,
                                    badge: idx == 0 ? "Life’s pick" : nil
                                ) {
                                    picks[access] = idx
                                }
                            }
                        }
                        .appears(Motion.arrives)
                    }
                }
            }
        }
    }

    private var pendantOptionsList: some View {
        let options = PhoneAccess.pendant.choices?.options ?? []
        return VStack(spacing: Metrics.Spacing.s) {
            ForEach(Array(options.enumerated()), id: \.offset) { idx, option in
                OnboardingOptionCard(
                    title: option.title,
                    subtitle: option.line,
                    isSelected: pick(.pendant) == idx,
                    badge: nil
                ) {
                    picks[.pendant] = idx
                }
            }
        }
    }

    @ViewBuilder private func accessFooter(
        _ access: PhoneAccess,
        state: ActionPillState,
        needsSettings: Bool
    ) -> some View {
        let isNoPendantSelected = access == .pendant && pick(.pendant) == PhoneAccess.noPendantIndex
        VStack(spacing: Metrics.Spacing.xs) {
            if isNoPendantSelected {
                // Always a way out, even with Bluetooth refused or a scan under way.
                OnboardingActionButton(title: "Continue without pendant", state: .idle) { skipAccess(access) }
            } else if needsSettings && state == .idle {
                OnboardingActionButton(title: "Open Settings", action: openIOSSettings)
            } else {
                OnboardingActionButton(
                    title: access.setupButton(pendant: selectedPendantName),
                    loadingTitle: access.setupBusy(pendant: selectedPendantName),
                    approvedTitle: access.setupDone(pendant: selectedPendantName),
                    state: state
                ) {
                    triggerAccess(access)
                }
            }

            // Pendant already lists "I don't have one" directly as option 3, so no redundant link below.
            if access != .pendant {
                OnboardingQuietButton(
                    title: "Not now",
                    isDisabled: state != .idle
                ) {
                    skipAccess(access)
                }
            }
        }
    }

    // MARK: - Final Step: Bespoke Animated "You're all set" Finale

    private var allSetBodyContent: some View {
        VStack(alignment: .center, spacing: Metrics.Spacing.xl) {
            Spacer(minLength: Metrics.Spacing.xxl)

            AllSetCelebrationMark(isPresented: stageVisible)
                .stageElement(isPresented: stageVisible, order: 0, direction: transitionDirection)

            VStack(alignment: .center, spacing: Metrics.Spacing.m) {
                Text("You’re all set")
                    .font(.onboardingTitle)
                    .foregroundStyle(Palette.fg)
                    .multilineTextAlignment(.center)
                Text("Life is ready on this iPhone.\nEverything syncs privately with your computer.")
                    .font(.onboardingLead)
                    .foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.center)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .stageElement(isPresented: stageVisible, order: 1, direction: transitionDirection)

            Spacer(minLength: Metrics.Spacing.xl)
        }
        .frame(maxWidth: .infinity)
    }

    private var selectedPendantName: String { PhoneAccess.pendantName(pick: pick(.pendant)) }

    private func pick(_ access: PhoneAccess) -> Int {
        if access == .pendant, !(isDevReplay || isSimulatingPair), onboarding.record.hasNoPendant {
            return PhoneAccess.noPendantIndex
        }
        return picks[access] ?? 0
    }

    // MARK: - Sequential Stage Choreography Engine

    private func initializeFlowIfNeeded() {
        guard !didStartEntry else { return }
        didStartEntry = true
        let startsAtPair = isDevReplay || !life.isPaired || life.pairOffer?.isFirst == true
        startedWithPair = startsAtPair
        if startsAtPair {
            currentStage = .pair
        } else if let first = permissionSteps.first {
            currentStage = .access(first)
        } else {
            currentStage = .allSet
        }
        Task {
            try? await Task.sleep(for: .milliseconds(30))
            stageVisible = true
        }
    }

    func latchFlowStepsIfNeeded() {
        guard flowSteps == nil else { return }
        if isDevReplay || isSimulatingPair {
            flowSteps = OnboardingStore.activeAccesses
        } else {
            flowSteps = onboarding.pendingAccesses
        }
    }

    /// Clean two-beat transition: current stage exits completely to invisible before the next stage swaps and glides in.
    func transition(to next: Stage, direction: Int = 1, beforeEnter: (() -> Void)? = nil) {
        guard !isTransitioning else { return }
        pendingAdvanceTask?.cancel()
        pendingAdvanceTask = nil
        isTransitioning = true
        transitionDirection = direction
        stageVisible = false
        Task {
            try? await Task.sleep(for: .milliseconds(230))
            beforeEnter?()
            currentStage = next
            try? await Task.sleep(for: .milliseconds(25))
            stageVisible = true
            try? await Task.sleep(for: .milliseconds(360))
            isTransitioning = false
        }
    }

    /// Sequential fade-out -> swap -> fade-in for Pair screen sub-states (waiting <-> confirming) to prevent ghosting.
    func swapPairSubstate(_ mutate: @escaping () -> Void) {
        pairCardVisible = false
        Task {
            try? await Task.sleep(for: .milliseconds(210))
            mutate()
            try? await Task.sleep(for: .milliseconds(20))
            pairCardVisible = true
        }
    }

    private func goBack() {
        guard case .access(let access) = currentStage, let idx = permissionSteps.firstIndex(of: access), idx > 0 else {
            return
        }
        pendingAdvanceTask?.cancel()
        pendingAdvanceTask = nil
        let previous = permissionSteps[idx - 1]
        transition(to: .access(previous), direction: -1) {
            // Reset button state on the previous step so the user can freely change their choice.
            stepStates[previous] = .idle
        }
    }

    // MARK: - Actions

    func advance(after access: PhoneAccess) {
        guard let idx = permissionSteps.firstIndex(of: access) else {
            transition(to: .allSet, direction: 1)
            return
        }
        let nextIndex = idx + 1
        if permissionSteps.indices.contains(nextIndex) {
            transition(to: .access(permissionSteps[nextIndex]), direction: 1)
        } else {
            transition(to: .allSet, direction: 1)
        }
    }

    private func skipAccess(_ access: PhoneAccess) {
        if !(isDevReplay || isSimulatingPair) {
            onboarding.skip(access)
        }
        advance(after: access)
    }

    private func triggerAccess(_ access: PhoneAccess) {
        guard (stepStates[access] ?? .idle) == .idle, !inFlightAccesses.contains(access), !isTransitioning else {
            return
        }
        inFlightAccesses.insert(access)
        Motion.animate(Motion.onboardingButton) {
            stepStates[access] = .loading
        }

        Task {
            // Dev replay simulates pendant & already-granted steps cleanly without touching real hardware.
            if isDevReplay || isSimulatingPair {
                if access == .pendant || !PhoneAccess.isPending(onboarding.status(access)) {
                    try? await Task.sleep(for: .milliseconds(access == .pendant ? 900 : 620))
                    inFlightAccesses.remove(access)
                    guard currentStage == .access(access) else { return }
                    scheduleCelebrateAndAdvance(access)
                    return
                }
            }

            await onboarding.allow(access, pick: pick(access))
            if access == .pendant {
                if onboarding.permissions.bluetooth != .off {
                    hasGivenUp = false
                    let kind: DeviceKind = PhoneAccess.pendantPick(pick(.pendant)) == .omi ? .omi : .limitless
                    await capture.discoverPendant(kind: kind) { pairingSince = .now }
                } else {
                    inFlightAccesses.remove(access)
                    Motion.animate(Motion.standard) { stepStates[access] = .idle }
                }
                return
            }

            let updated = onboarding.status(access)
            inFlightAccesses.remove(access)
            guard currentStage == .access(access) else { return }
            if updated == .allowed || updated == .asked || (access == .location && updated == .half) {
                try? await Task.sleep(for: .milliseconds(220))
                guard currentStage == .access(access) else { return }
                scheduleCelebrateAndAdvance(access)
            } else {
                try? await Task.sleep(for: .milliseconds(180))
                Motion.animate(Motion.standard) {
                    stepStates[access] = .idle
                }
            }
        }
    }

    private func scheduleCelebrateAndAdvance(_ access: PhoneAccess) {
        pendingAdvanceTask?.cancel()
        Motion.animate(Motion.onboardingApproved) {
            stepStates[access] = .approved
        }
        pendingAdvanceTask = Task {
            // Unhurried beat so the confirmed state settles naturally before gliding out.
            do {
                try await Task.sleep(for: .milliseconds(1050))
            } catch {
                return
            }
            guard !Task.isCancelled, currentStage == .access(access) else { return }
            advance(after: access)
        }
    }

    private func handleReturnFromSettings() async {
        await onboarding.permissions.refresh(noting: life.thread)
        guard case .access(let current) = currentStage else { return }
        guard (stepStates[current] ?? .idle) == .idle, !inFlightAccesses.contains(current) else { return }
        let updated = onboarding.status(current)
        if updated == .allowed || updated == .asked {
            try? await Task.sleep(for: .milliseconds(260))
            guard currentStage == .access(current), (stepStates[current] ?? .idle) == .idle else { return }
            scheduleCelebrateAndAdvance(current)
        }
    }

    private func finishFlow() {
        if isSimulatingPair && !life.isPaired {
            transition(to: .pair, direction: -1) {
                devPairPhase = .waiting
                devPairPassedChecks = 0
                pairButtonState = .idle
                stepStates = [:]
            }
            return
        }
        if !isDevReplay {
            onboarding.completeFlow()
        }
        onFinished()
    }

    func openIOSSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) {
            UIApplication.shared.open(url)
        }
    }
}
