import LifeOnboarding
import CaptureTypes
import LifeReadState
import LifeThreadState
import LifeWire
import AVFoundation
import Capture
import Incidents
import LifeUI
import PendantProtocol
import SwiftUI

/// Single continuous cinematic onboarding stage outside the chat thread:
/// Pair with Mac -> Notifications -> Your pendant -> Location -> Microphone -> Apple Health -> You're all set -> Thread.
/// Never pushes screens right-to-left: background, calm top mist, top bar, and airy floating footer stay anchored while
/// step elements exit cleanly to invisible, swap, and glide in with staggered motion-design timing.
struct OnboardingFlowView: View {
    @Environment(LifeStore.self) var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(LifeThread.self) private var thread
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
    /// Pendant discovery tracking.
    @State private var pairingSince: Date?
    @State private var hasGivenUp = false
    @State private var deferredPendant: DeviceKind?
    @State private var attemptedKind: DeviceKind?
    /// Per-step option picks (`Notifications` Focus mode, `Pendant` model).
    @State private var picks: [PhoneAccess: Int] = [:]
    /// Whether optional details are expanded on Notifications or Pendant.
    @State private var detailsOpen: Set<PhoneAccess> = []
    /// His tap on the last step's developer reporting switch, shown before Life's read confirms it.
    @State private var isReportingOn: Bool?

    /// Pairing stage state.
    @State var inlineScanError: String?
    @State var cameraAuth = AVCaptureDevice.authorizationStatus(for: .video)
    @State var pairButtonState: ActionPillState = .idle
    var pairCardVisible: Bool { flow.isPairVisible }

    private var includesPair: Bool {
        startedWithPair ?? (!life.isPaired || life.pairOffer?.isFirst == true)
    }

    var permissionSteps: [PhoneAccess] {
        if let flowSteps { return flowSteps }
        return onboarding.pendingAccesses
    }

    private var pairingFailure: PendantPairing.Failure? {
        .of(
            connection: capture.shown.connection, hasCaughtUp: true, hasGivenUp: hasGivenUp,
            kind: capture.shown.deviceKind, firmwareRevision: capture.shown.firmwareRevision)
    }

    /// Paired with this phone is enough to go on: the first sync downloads all the pendant already holds, which can be
    /// hours of audio over Bluetooth, and carries on in the background (the Pendant screen shows it).
    private var pendantPairing: PendantPairing {
        // An Omi updating first is found and connected, not paired yet: pairing goes on once it is done.
        if capture.omiUpdate.holdsPairing { return .pairing }
        // A missed scan has no discovered model. Use the one selected on this screen.
        if let pendantKind, let help = pairingFailure?.setupHelp(for: pendantKind) { return .failed(help) }
        return .of(
            connection: capture.shown.connection, hasCaughtUp: true, hasGivenUp: hasGivenUp,
            kind: capture.shown.deviceKind, firmwareRevision: capture.shown.firmwareRevision,
            modelNumber: capture.shown.modelNumber)
    }

    private var pendantSetupDisplay: PendantPairing.SetupDisplay {
        PendantPairing.SetupDisplay(
            hasStarted: pairingSince != nil || hasGivenUp,
            isAllowed: onboarding.status(.pendant) == .allowed,
            hasFailure: pairingFailure != nil,
            holdsPairing: capture.omiUpdate.holdsPairing,
            hasActiveUpdate: capture.omiUpdate.isActiveAtSetup)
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
        return idx > 0 && !capture.omiUpdate.state.isRunning
    }

    var body: some View {
        ZStack {
            Palette.bg.ignoresSafeArea()
            OnboardingAmbientGlow()

            ScrollViewReader { reader in
                ScrollView {
                    stageBody
                        .padding(.horizontal, Metrics.gutter)
                        .padding(.top, currentStage == .allSet ? Metrics.Spacing.xxl : Metrics.Spacing.xl)
                        .padding(.bottom, Metrics.Spacing.xxl)
                        .frame(maxWidth: .infinity)
                }
                .onChange(of: detailsOpen.contains(.pendant)) { _, expanded in
                    guard expanded else { return }
                    Motion.animate(Motion.onboardingStep) { reader.scrollTo(PhoneAccess.pendant, anchor: .top) }
                }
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
            if pendantPairing == .paired {
                pairingSince = nil
                inFlightAccesses.remove(.pendant)
                if currentStage == .access(.pendant), stepStates[.pendant] != .approved {
                    scheduleCelebrateAndAdvance(.pendant)
                }
            } else if case .failed = pendantPairing {
                if let pairingFailure { onboarding.reporter.failed(pairingFailure) }
                inFlightAccesses.remove(.pendant)
                Motion.animate(Motion.standard) { stepStates[.pendant] = .idle }
            }
        }
        // Not while its firmware updates: the update bounds its own waits (`OmiUpdateRun`).
        .onChange(of: PendantPairing.waitsForBluetooth(capture.shown.connection)) {
            if PendantPairing.waitsForBluetooth(capture.shown.connection) { hasGivenUp = false }
        }
        .givesUpPairing(
            since: capture.omiUpdate.holdsPairing || PendantPairing.waitsForBluetooth(capture.shown.connection)
                ? nil : pairingSince, phase: { pendantPairing },
            hasGivenUp: $hasGivenUp
        )
        .onChange(of: currentStage, initial: true) { old, new in
            if old == .pair, new != .pair { onboarding.reporter.left(.pair, isSkipped: false) }
            onboarding.reporter.shown(new)
        }
        .onDisappear {
            capture.leavePairing()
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
                            .glassEffect(.bar.interactive(), in: .circle)
                            .contentShape(.circle)
                    }
                    .buttonStyle(.plain)
                    .disabled(isTransitioning)
                    .accessibilityLabel(GlanceCopy.back)
                    .transition(.opacity.combined(with: .scale(scale: 0.88)))
                }

                Spacer(minLength: 0)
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
            let needsSettings = PhoneAccess.needsSettings(status) || status == .half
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
                        .lineSpacing(Metrics.Spacing.tight)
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
                let display = pendantSetupDisplay
                pendantOptionsList.disabled(capture.omiUpdate.holdsPairing || inFlightAccesses.contains(.pendant))
                pendantConfirmation
                if display.showsPairingBox, let pendantKind {
                    let name = PhoneAccess.pendant.choices?.options[pick(.pendant)].title ?? "pendant"
                    PendantPairingBox(
                        name: "Your \(name)", pairing: pendantPairing, battery: nil,
                        waitsForApproval: {
                            if case .pairingPending = capture.shown.connection { true } else { false }
                        }(),
                        checkingBluetooth: capture.shown.connection == .idle,
                        kind: pendantKind,
                        choose: choosePendant,
                        rescan: { Task { await pairPendant(skippingTried: false) } },
                        notThisOne: capture.hasKnownPendant
                            ? nil : { Task { await pairPendant(skippingTried: true) } }
                    )
                    .appears(Motion.arrives)
                }
                if display.showsUpdateSection {
                    OmiUpdateSection(isPairing: true).appears(Motion.arrives)
                }
                if let pendantKind, pendantPairing != .paired,
                    pairingFailure?.needsBluetoothSettings != true, pairingFailure != .bluetoothUnsupported
                {
                    QuietChip(title: isExpanded ? "Hide light guide" : "Show light guide") {
                        Motion.animate(Motion.onboardingStep) {
                            if isExpanded { detailsOpen.remove(access) } else { detailsOpen.insert(access) }
                        }
                    }
                    .id(PhoneAccess.pendant)
                    .accessibilityIdentifier("pendant.lightGuide.open")
                    if isExpanded { LightGuideRows(kind: pendantKind) }
                }
            } else {
                PermissionPreviewCard(access: access)

                if access == .location {
                    Text("iPhone asks twice. Tap “Allow While Using App”,\nthen “Change to Always Allow”.")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center)
                        .lineSpacing(Metrics.Spacing.tight)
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
            } else if access == .pendant && !pendantSetupDisplay.showsPrimaryAction {
                // The OmiUpdateCard above owns the primary action ("Update now" / "Check again").
                EmptyView()
            } else if access == .pendant && pairingFailure == .bluetoothOff {
                Text("Turn on Bluetooth in Settings › Bluetooth, then return to Life.").font(.line)
            } else if needsSettings, state == .idle {
                ActionPill(isCompact: false, title: GlanceCopy.openSettings, action: openAppSettings)
            } else {
                ActionPill(
                    isCompact: false,
                    title: access == .pendant && pairingFailure?.missedScan == true
                        ? PhoneCopy.scanAgain : access.setupButton(pendant: selectedPendantName),
                    loadingTitle: access.setupBusy(pendant: selectedPendantName),
                    approvedTitle: access.setupDone(pendant: selectedPendantName),
                    state: state
                ) {
                    triggerAccess(access)
                }
            }

            if access == .pendant && !isNoPendantSelected && !capture.omiUpdate.state.isRunning && state != .approved {
                // Leaving pairing for later is different from saying there is no pendant.
                QuietChip(
                    title: "Cancel pairing and finish later",
                    isDisabled: isTransitioning
                ) {
                    deferredPendant = pendantKind
                    capture.leavePairing()
                    onboarding.reporter.left(.access(.pendant), isSkipped: true)
                    advance(after: .pendant)
                }
            } else if access != .pendant {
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

    @ViewBuilder private var pendantConfirmation: some View {
        if !capture.omiUpdate.isActiveAtSetup, capture.hasKnownPendant,
            let line = PendantPairing.setupStatus(
                capture.shown, paired: capture.knownPeripheral, kind: CaptureStore.pairedKind)
        {
            VStack(spacing: Metrics.Spacing.xs) {
                Text(line).font(.rowTitle)
                if let at = capture.lastCaughtUp {
                    Text("Last pendant sync on this iPhone: \(at, style: .relative) ago.")
                } else {
                    Text("Check sync progress on Life’s Pendant page.")
                }
            }
            .font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
        } else if currentStage == .allSet, let deferredPendant, !capture.hasKnownPendant {
            Text(
                deferredPendant == .omi
                    ? "Omi pairing isn’t confirmed. Check Pendant in Life on this iPhone."
                    : "Pendant pairing isn’t confirmed. Check Pendant in Life on this iPhone."
            )
            .font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
        }
    }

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
                    .lineSpacing(Metrics.Spacing.tight)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .stageElement(isPresented: stageVisible, order: 1, direction: transitionDirection)

            VStack(spacing: Metrics.Spacing.l) {
                OwnerVoiceInvitation(isOnboarding: true)
                pendantConfirmation
                if capture.hasKnownPendant {
                    PendantTranscriptionPrompt()
                }
            }
            .stageElement(isPresented: stageVisible, order: 2, direction: transitionDirection)

            reportingSwitch
                .stageElement(isPresented: stageVisible, order: 2, direction: transitionDirection)

            Spacer(minLength: Metrics.Spacing.xl)
        }
        .frame(maxWidth: .infinity)
    }

    /// Developer reporting, shown once: on by default, one switch over Life's two (Settings › Privacy keeps each).
    private var reportingSwitch: some View {
        HStack(spacing: Metrics.Spacing.m) {
            Text("Share usage and error reports with Life’s developer. Never your words or recordings.")
                .font(.line)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            RowSwitch(
                title: "Share usage and error reports",
                isOn: isReportingOn ?? settings.value?.isReportingOn ?? true
            ) { isOn in
                isReportingOn = isOn
                Task {
                    if await life.setReporting(isOn) != nil { isReportingOn = nil }
                }
            }
        }
        .task { await life.refreshSettings() }
    }

    private var selectedPendantName: String { PhoneAccess.pendantName(pick: pick(.pendant)) }

    private func pick(_ access: PhoneAccess) -> Int {
        if access == .pendant, onboarding.record.hasNoPendant {
            return PhoneAccess.noPendantIndex
        }
        return picks[access] ?? 0
    }

    // MARK: - Sequential OnboardingStage Choreography Engine

    private func initializeFlowIfNeeded() {
        guard !didStartEntry else { return }
        didStartEntry = true
        let startsAtPair = !life.isPaired || life.pairOffer?.isFirst == true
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
        flowSteps = onboarding.pendingAccesses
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
        if access == .pendant {
            capture.leavePairing()
            pairingSince = nil
            inFlightAccesses.remove(.pendant)
            stepStates[.pendant] = .idle
        }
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
        onboarding.skip(access)
        // Going on without a pendant ends an Omi update's setup step and its hold, unless it runs.
        if access == .pendant {
            deferredPendant = nil
            capture.leavePairing()
        }
        onboarding.reporter.left(.access(access), isSkipped: true)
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
            await onboarding.allow(access, pick: pick(access))
            if access == .pendant {
                if onboarding.permissions.bluetooth != .off {
                    await pairPendant(skippingTried: false)
                    // If Bluetooth is off/unsupported, `pendantPairing` was already `.failed` so `.onChange` won't
                    // fire; release the loading pill immediately so the user can retry or open Settings.
                    if case .failed = pendantPairing {
                        inFlightAccesses.remove(access)
                        Motion.animate(Motion.standard) { stepStates[access] = .idle }
                    }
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

    /// The model he picked.
    private var pendantKind: DeviceKind? {
        PhoneAccess.pendantPick(pick(.pendant)).map { $0 == .omi ? .omi : .limitless }
    }

    /// Looks for the model he picked, alone: an Omi and a Limitless nearby never make him choose.
    private func pairPendant(skippingTried: Bool) async {
        guard let kind = pendantKind else { return }
        let changed = attemptedKind != nil && kind != attemptedKind && !capture.hasKnownPendant
        let retry =
            !changed && !skippingTried && pairingFailure == .didNotPair ? capture.shown.connection.peripheral : nil
        attemptedKind = kind
        hasGivenUp = false
        await capture.discoverPendant(kind: kind, skippingTried: skippingTried || changed, retrying: retry) {
            pairingSince = .now
            onboarding.reporter.pairingBegan(kind)
        }
    }

    /// His pick among several heard: the wait for it to pair starts now.
    private func choosePendant(_ pendant: DiscoveredPendant) {
        if case .choosing(let heard) = capture.shown.connection {
            onboarding.reporter.chose(isClosest: heard.first?.id == pendant.id)
        }
        hasGivenUp = false
        pairingSince = .now
        Task { await capture.choosePendant(pendant.id) }
    }

    private func scheduleCelebrateAndAdvance(_ access: PhoneAccess) {
        flow.cancel(.advance)
        Motion.animate(Motion.onboardingApproved) {
            stepStates[access] = .approved
        }
        onboarding.reporter.left(.access(access), isSkipped: false)
        flow.perform(.advance) {
            // Unhurried beat so the confirmed state settles naturally before gliding out.
            guard await flow.pause(.advance) else { return }
            guard !Task.isCancelled, currentStage == .access(access) else { return }
            advance(after: access)
        }
    }

    private func handleReturnFromSettings() async {
        await onboarding.permissions.refresh(noting: thread)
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
        onboarding.reporter.left(.allSet, isSkipped: false)
        onboarding.completeFlow()
    }

    private func returnedFromSettings() { Task { await handleReturnFromSettings() } }

}
