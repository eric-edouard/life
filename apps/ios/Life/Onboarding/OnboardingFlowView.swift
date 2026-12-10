import LifeOnboarding
import CaptureTypes
import LifeWire
import AVFoundation
import Capture
import Incidents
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
    var flow: OnboardingFlowMachine { onboarding.flow }
    var currentStage: OnboardingStage {
        get { flow.stage }
        nonmutating set { flow.reset(to: newValue) }
    }
    var stageVisible: Bool {
        get { flow.isVisible }
        nonmutating set { flow.isVisible = newValue }
    }
    var transitionDirection: Int { flow.direction }
    private var isTransitioning: Bool { flow.isTransitioning }
    @State private var didStartEntry = false

    /// Per-step primary button state (`.idle` -> `.loading` -> `.approved`).
    @State private var stepStates: [PhoneAccess: ActionPillState] = [:]
    /// Accesses currently awaiting an OS permission prompt or pendant discovery so `scenePhase` never double-triggers.
    @State private var inFlightAccesses: Set<PhoneAccess> = []
    /// Delayed auto-advance after approval; cancelled immediately on `goBack()`, stage transition, or disappear.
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
    var pairCardVisible: Bool { flow.isPairVisible }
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
            returnedFromSettings()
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
            flow.cancel()
            flow.cancel(.pairAdvance)
            flow.cancel(.advance)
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
                    .accessibilityLabel(GlanceCopy.back)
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

    // MARK: - OnboardingStage Body & Footer Routing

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
            ActionPill(isCompact: false, title: "Open Life", action: finishFlow)
        }
    }

    // MARK: - Steps 1..5: Dedicated Permission Steps on the Same Continuous OnboardingStage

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
                PermissionPreviewCard(access: access)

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
                                OptionCard(
                                    title: option.title,
                                    subtitle: option.line,
                                    isSelected: pick(access) == idx,
                                    badge: idx == 0 ? GlanceCopy.lifeSPick : nil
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
                OptionCard(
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
                ActionPill(isCompact: false, title: "Continue without pendant", state: .idle) { skipAccess(access) }
            } else if needsSettings && state == .idle {
                ActionPill(isCompact: false, title: GlanceCopy.openSettings, action: openIOSSettings)
            } else {
                ActionPill(
                    isCompact: false,
                    title: access == .pendant && capture.shown.connection == .scanTimedOut
                        ? PhoneCopy.scanAgain : access.setupButton(pendant: selectedPendantName),
                    loadingTitle: access.setupBusy(pendant: selectedPendantName),
                    approvedTitle: access.setupDone(pendant: selectedPendantName),
                    state: state
                ) {
                    triggerAccess(access)
                }
            }

            // Pendant already lists "I don't have one" directly as option 3, so no redundant link below.
            if access != .pendant {
                QuietChip(
                    title: GlanceCopy.notNow,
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
                Text(GlanceCopy.youReAllSet)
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

    // MARK: - Sequential OnboardingStage Choreography Engine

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
            guard await flow.pause(.initialReveal) else { return }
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
    func transition(to next: OnboardingStage, direction: Int = 1, beforeEnter: (@MainActor () -> Void)? = nil) {
        flow.cancel(.advance)
        flow.transition(to: next, direction: direction, beforeEnter: beforeEnter)
    }

    func swapPairSubstate(_ mutate: @escaping @MainActor () -> Void) {
        flow.perform(.pairSwap) { await flow.swapPair(mutate) }
    }

    private func goBack() {
        flow.cancel()
        guard case .access(let access) = currentStage, let idx = permissionSteps.firstIndex(of: access), idx > 0 else {
            return
        }
        flow.cancel(.advance)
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
        if flow.isTransitioning { flow.whenSettled { skipAccess(access) }; return }
        if !(isDevReplay || isSimulatingPair) {
            onboarding.skip(access)
        }
        advance(after: access)
    }

    private func triggerAccess(_ access: PhoneAccess) {
        if flow.isTransitioning { flow.whenSettled { triggerAccess(access) }; return }
        guard (stepStates[access] ?? .idle) == .idle, !inFlightAccesses.contains(access), !isTransitioning else {
            return
        }
        inFlightAccesses.insert(access)
        Motion.animate(Motion.onboardingButton) {
            stepStates[access] = .loading
        }

        flow.perform(.access) {
            // Dev replay simulates pendant & already-granted steps cleanly without touching real hardware.
            if isDevReplay || isSimulatingPair {
                if access == .pendant || !PhoneAccess.isPending(onboarding.status(access)) {
                    guard await flow.pause(access == .pendant ? .simulatedPendant : .simulatedAccess) else { return }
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
                guard await flow.pause(.approvalSettle) else { return }
                guard currentStage == .access(access) else { return }
                scheduleCelebrateAndAdvance(access)
            } else {
                guard await flow.pause(.approvalReset) else { return }
                Motion.animate(Motion.standard) {
                    stepStates[access] = .idle
                }
            }
        }
    }

    private func scheduleCelebrateAndAdvance(_ access: PhoneAccess) {
        flow.cancel(.advance)
        Motion.animate(Motion.onboardingApproved) {
            stepStates[access] = .approved
        }
        flow.perform(.advance) {
            // Unhurried beat so the confirmed state settles naturally before gliding out.
            guard await flow.pause(.advance) else { return }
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
            guard await flow.pause(.returnSettle) else { return }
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

    private func returnedFromSettings() { Task { await handleReturnFromSettings() } }

}
