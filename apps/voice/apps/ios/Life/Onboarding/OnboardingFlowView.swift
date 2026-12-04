import AVFoundation
import Capture
import Incidents
import LifeConnector
import MacLink
import ServerAPI
import SwiftUI
import UIKit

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

    @Environment(LifeStore.self) private var life
    @Environment(SyncStore.self) private var sync
    @Environment(CaptureStore.self) private var capture
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scenePhase

    /// Latched on entry so the stage sequence never mutates mid-flow when pairing completes or a permission is granted.
    @State private var startedWithPair: Bool?
    @State private var flowSteps: [PhoneAccess]?
    @State private var currentStage: Stage = .pair
    @State private var stageVisible = false
    @State private var transitionDirection = 1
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
    @State private var inlineScanError: String?
    @State private var cameraAuth = AVCaptureDevice.authorizationStatus(for: .video)
    @State private var pairButtonState: ActionPillState = .idle
    @State private var pairCardVisible = true
    @State private var pairAutoAdvanceTask: Task<Void, Never>?
    /// Simulated pairing state in `DEV_VARIANT` so the owner can step through the full flow cleanly.
    @State private var devPairPhase: DevPairPhase = .waiting
    @State private var devPairPassedChecks = 0

    private enum DevPairPhase: Equatable { case waiting, confirming, pairing, paired }

    private var isSimulatingPair: Bool {
        #if DEV_VARIANT
            return devPairPhase != .waiting
        #else
            return false
        #endif
    }

    private var includesPair: Bool {
        startedWithPair ?? (isDevReplay || !life.isPaired || life.pairOffer?.isFirst == true)
    }

    private var permissionSteps: [PhoneAccess] {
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

    private var currentProgressIndex: Int? {
        switch currentStage {
        case .pair: 0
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

    // MARK: - Step 0: Pair with your Mac

    private var isWaitingForQR: Bool {
        if isSimulatingPair { return devPairPhase == .waiting }
        return life.pairOffer == nil
    }

    private var pairBodyContent: some View {
        VStack(alignment: .center, spacing: Metrics.Spacing.xxl) {
            VStack(alignment: .center, spacing: Metrics.Spacing.l) {
                OnboardingHeroMark(kind: .pair)
                    .stageElement(isPresented: stageVisible, order: 0, direction: transitionDirection)

                VStack(alignment: .center, spacing: Metrics.Spacing.m) {
                    Text(pairTitle)
                        .font(.onboardingTitle)
                        .foregroundStyle(Palette.fg)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    if isWaitingForQR {
                        PairMenuBarInstruction()
                    } else {
                        Text(pairLead)
                            .font(.onboardingLead)
                            .foregroundStyle(Palette.muted)
                            .multilineTextAlignment(.center)
                            .lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .opacity(pairCardVisible ? 1 : 0)
                .animation(Motion.onboardingExit, value: pairCardVisible)
                .stageElement(isPresented: stageVisible, order: 1, direction: transitionDirection)
            }

            pairStageCenter
                .opacity(pairCardVisible ? 1 : 0)
                .offset(y: pairCardVisible ? 0 : 8)
                .animation(pairCardVisible ? Motion.onboardingEnter : Motion.onboardingExit, value: pairCardVisible)
                .stageElement(isPresented: stageVisible, order: 2, direction: transitionDirection)
        }
        .frame(maxWidth: .infinity)
    }

    private var pairTitle: String {
        if isSimulatingPair {
            switch devPairPhase {
            case .waiting: return "Pair with your Mac"
            case .confirming: return "Confirm your Mac"
            case .pairing: return "Connecting…"
            case .paired: return "Paired with your Mac"
            }
        } else if let offer = life.pairOffer {
            switch offer.phase {
            case .confirming: return "Confirm your Mac"
            case .pairing: return "Connecting…"
            case .done: return offer.isAllKept ? "Paired with your Mac" : "Could not pair"
            }
        } else {
            return "Pair with your Mac"
        }
    }

    /// Deduplicates identical hostnames across `.life` and `.voice` connections (e.g. `life.ericedouard.com` once).
    private func uniqueAddresses(for offer: PairOffer) -> String {
        var seen = Set<String>()
        let unique = offer.connections.map(offer.address).filter { seen.insert($0).inserted }
        return unique.joined(separator: " · ")
    }

    private var pairLead: String {
        if isSimulatingPair {
            switch devPairPhase {
            case .waiting: return ""
            case .confirming: return "Connect this iPhone privately\nto macbook-pro.local."
            case .pairing: return "Checking your link and opening\nyour private thread."
            case .paired: return "Your Mac is connected."
            }
        } else if let offer = life.pairOffer {
            let addresses = uniqueAddresses(for: offer)
            switch offer.phase {
            case .confirming: return "Connect this iPhone privately\nto \(addresses)."
            case .pairing: return "Checking \(addresses)\nand opening your private thread."
            case .done:
                return offer.isAllKept
                    ? "Your Mac is connected."
                    : "Something interrupted the connection.\nYou can try again."
            }
        } else {
            return ""
        }
    }

    private var inlineScannerState: InlineScannerState {
        switch cameraAuth {
        case .authorized: .live
        case .notDetermined: .notAsked
        default: .denied
        }
    }

    private var isInlineCameraActive: Bool {
        currentStage == .pair
            && stageVisible
            && inlineScannerState == .live
            && !isSimulatingPair
            && life.pairOffer == nil
            && door.shown.isEmpty
    }

    @ViewBuilder private var pairStageCenter: some View {
        if isSimulatingPair {
            devPairBody
        } else if let offer = life.pairOffer {
            realOfferBody(offer)
        } else {
            OnboardingPairStage(
                scannerState: inlineScannerState,
                errorMessage: inlineScanError
            ) {
                InlineQRPreview(isActive: isInlineCameraActive, onCode: handleInlineScanned)
            }
        }
    }

    @ViewBuilder private var devPairBody: some View {
        switch devPairPhase {
        case .waiting:
            EmptyView()
        case .confirming:
            OnboardingNoteCard(
                icon: .shield,
                title: "macbook-pro.local",
                message: "End-to-end encrypted.\nYour data stays on your Mac."
            )
        case .pairing, .paired:
            let lines = CheckLine.lines(
                "dev-life",
                ["The link is valid", "The Mac accepts this phone", "Your thread reads"],
                passed: devPairPassedChecks,
                failedAt: nil,
                isRunning: devPairPhase == .pairing
            )
            CheckLines(lines: lines)
                .padding(Metrics.Spacing.l)
                .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.block))
        }
    }

    @ViewBuilder private func realOfferBody(_ offer: PairOffer) -> some View {
        if offer.phase == .confirming {
            VStack(spacing: Metrics.Spacing.m) {
                OnboardingNoteCard(
                    icon: .shield,
                    title: uniqueAddresses(for: offer),
                    message: "End-to-end encrypted.\nYour data stays on your Mac."
                )
                if let replaced = offer.replaced(life: life, sync: sync) {
                    Text(replaced)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        } else {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                ForEach(offer.connections) { connection in
                    if offer.connections.count > 1 { Caps(connection.name) }
                    CheckLines(lines: offer.checkLines(for: connection, hostLabel: "Mac"))
                }
                if offer.phase == .done {
                    ForEach(offer.connections) { connection in
                        if let reason = offer.runs[connection]?.reason {
                            let keptOld =
                                offer.runs[connection]?.isKept == false
                                && (connection == .life ? life.isPaired : sync.isPaired)
                            Text(reason + (keptOld ? " Your old pairing still works." : ""))
                                .font(.line)
                                .foregroundStyle(Palette.flag)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
            .padding(Metrics.Spacing.l)
            .background(Palette.card, in: .rect(cornerRadius: Metrics.Radius.block))
        }
    }

    @ViewBuilder private var pairFooter: some View {
        VStack(spacing: Metrics.Spacing.s) {
            if isSimulatingPair {
                devPairFooter
            } else if let offer = life.pairOffer {
                realOfferFooter(offer)
            } else {
                switch inlineScannerState {
                case .notAsked:
                    OnboardingActionButton(title: "Allow camera", action: requestCameraAccess)
                case .denied:
                    OnboardingActionButton(title: "Open Settings", action: openIOSSettings)
                case .live:
                    EmptyView()
                }
                OnboardingQuietButton(
                    title: "Other options",
                    look: inlineScannerState == .live ? .pill : .text,
                    action: openOtherOptions
                )
            }
        }
        .opacity(pairCardVisible ? 1 : 0)
        .animation(Motion.onboardingExit, value: pairCardVisible)
    }

    @ViewBuilder private var devPairFooter: some View {
        switch devPairPhase {
        case .waiting:
            EmptyView()
        case .confirming:
            OnboardingActionButton(
                title: "Pair this phone",
                loadingTitle: "Pairing…",
                approvedTitle: "Paired",
                state: pairButtonState
            ) {
                runSimulatedPair()
            }
            OnboardingQuietButton(title: "Cancel", isDisabled: pairButtonState != .idle) {
                swapPairSubstate {
                    devPairPhase = .waiting
                }
            }
        case .pairing, .paired:
            OnboardingActionButton(
                title: "Pair this phone",
                loadingTitle: "Pairing…",
                approvedTitle: "Paired",
                state: devPairPhase == .paired ? .approved : .loading,
                allowTapWhenApproved: true
            ) {
                if devPairPhase == .paired {
                    advanceFromPair()
                }
            }
        }
    }

    @ViewBuilder private func realOfferFooter(_ offer: PairOffer) -> some View {
        switch offer.phase {
        case .confirming:
            OnboardingActionButton(
                title: "Pair this phone",
                loadingTitle: "Pairing…",
                approvedTitle: "Paired",
                state: pairButtonState
            ) {
                Task { await runRealPair(offer) }
            }
            .accessibilityIdentifier(AID.pairConfirm)
            OnboardingQuietButton(title: "Cancel", isDisabled: pairButtonState != .idle) {
                swapPairSubstate {
                    life.pairOffer = nil
                }
            }
            .accessibilityIdentifier(AID.pairCancel)
        case .pairing:
            OnboardingActionButton(
                title: "Pair this phone",
                loadingTitle: "Pairing…",
                approvedTitle: "Paired",
                state: .loading
            ) {}
        case .done where offer.isAllKept:
            OnboardingActionButton(
                title: "Continue",
                approvedTitle: "Paired",
                state: .approved,
                allowTapWhenApproved: true
            ) {
                advanceFromPair()
            }
            .accessibilityIdentifier(AID.pairDone)
        case .done:
            OnboardingActionButton(
                title: "Try again",
                loadingTitle: "Pairing…",
                approvedTitle: "Paired",
                state: pairButtonState
            ) {
                Task { await runRealPair(offer) }
            }
            .accessibilityIdentifier(AID.pairRetry)
            OnboardingQuietButton(title: "Cancel") {
                swapPairSubstate {
                    life.pairOffer = nil
                }
            }
            .accessibilityIdentifier(AID.pairCancel)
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
                    Text(headline(for: access))
                        .font(.onboardingTitle)
                        .foregroundStyle(Palette.fg)
                        .multilineTextAlignment(.center)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(leadCopy(for: access))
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
            if needsSettings && state == .idle {
                OnboardingActionButton(title: "Open Settings", action: openIOSSettings)
            } else {
                OnboardingActionButton(
                    title: isNoPendantSelected ? "Continue without pendant" : primaryTitle(for: access),
                    loadingTitle: loadingTitle(for: access),
                    approvedTitle: approvedTitle(for: access),
                    state: state
                ) {
                    if isNoPendantSelected {
                        skipAccess(access)
                    } else {
                        triggerAccess(access)
                    }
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
                Text("Life is ready on this iPhone.\nEverything syncs privately with your Mac.")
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

    // MARK: - Straight-to-the-Point Copy (Zero Fluff, Clean Line Breaks)

    private func headline(for access: PhoneAccess) -> String {
        switch access {
        case .notifications: "Notifications"
        case .pendant: "Your pendant"
        case .location: "Location"
        case .microphone: "Microphone"
        case .health: "Apple Health"
        }
    }

    private func leadCopy(for access: PhoneAccess) -> String {
        switch access {
        case .notifications: "Only for things that need you:\na reply, a payment, or when to leave."
        case .pendant: "Pick yours to pair over Bluetooth."
        case .location: "Tags conversations with where\nthey happened."
        case .microphone: "Hold the mic in the bar to talk.\nOnly your words are kept."
        case .health: "Sleep and workouts, read only.\nLife never writes to Health."
        }
    }

    private func primaryTitle(for access: PhoneAccess) -> String {
        switch access {
        case .notifications: "Allow notifications"
        case .pendant: "Pair \(selectedPendantName)"
        case .location: "Allow location"
        case .microphone: "Allow microphone"
        case .health: "Connect Apple Health"
        }
    }

    private func loadingTitle(for access: PhoneAccess) -> String {
        switch access {
        case .pendant: "Looking for \(selectedPendantName)…"
        case .health: "Connecting…"
        default: "Allowing…"
        }
    }

    private func approvedTitle(for access: PhoneAccess) -> String {
        switch access {
        case .pendant: "\(selectedPendantName) paired"
        case .health: "Connected"
        case .location: "Location allowed"
        default: "Allowed"
        }
    }

    private var selectedPendantName: String {
        pick(.pendant) == 1 ? "Limitless" : "Omi"
    }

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

    private func latchFlowStepsIfNeeded() {
        guard flowSteps == nil else { return }
        if isDevReplay || isSimulatingPair {
            flowSteps = OnboardingStore.activeAccesses
        } else {
            flowSteps = onboarding.pendingAccesses
        }
    }

    /// Clean two-beat transition: current stage exits completely to invisible before the next stage swaps and glides in.
    private func transition(to next: Stage, direction: Int = 1, beforeEnter: (() -> Void)? = nil) {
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
    private func swapPairSubstate(_ mutate: @escaping () -> Void) {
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

    private func requestCameraAccess() {
        Task {
            let granted = await AVCaptureDevice.requestAccess(for: .video)
            Motion.animate(Motion.onboardingStep) {
                cameraAuth = granted ? .authorized : .denied
            }
        }
    }

    private func handleInlineScanned(_ raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed), let offer = PairOffer(link: url) else {
            Motion.animate(Motion.standard) {
                inlineScanError = "That isn’t a Life pairing code."
            }
            return
        }
        inlineScanError = nil
        swapPairSubstate {
            if isDevReplay {
                devPairPhase = .confirming
            } else {
                offer.isFirst = !life.isPaired
                life.pairOffer = offer
            }
        }
    }

    private func openOtherOptions() {
        #if DEV_VARIANT
            let preview: (() -> Void)? = {
                swapPairSubstate {
                    devPairPhase = .confirming
                }
            }
        #else
            let preview: (() -> Void)? = nil
        #endif
        door.open(.pairOtherOptions(onPreviewFlow: preview))
    }

    private func runSimulatedPair() {
        guard pairButtonState == .idle else { return }
        Motion.animate(Motion.onboardingButton) {
            pairButtonState = .loading
            devPairPhase = .pairing
            devPairPassedChecks = 1
        }
        Task {
            try? await Task.sleep(for: .milliseconds(500))
            Motion.animate(Motion.standard) { devPairPassedChecks = 2 }
            try? await Task.sleep(for: .milliseconds(520))
            Motion.animate(Motion.onboardingApproved) {
                devPairPassedChecks = 3
                devPairPhase = .paired
                pairButtonState = .approved
            }
            // Let the calm Paired state breathe (~2.2 s), or advance immediately if tapped in a rush.
            schedulePairAutoAdvance()
        }
    }

    private func schedulePairAutoAdvance() {
        pairAutoAdvanceTask?.cancel()
        pairAutoAdvanceTask = Task {
            try? await Task.sleep(for: .milliseconds(2200))
            guard !Task.isCancelled else { return }
            advanceFromPair()
        }
    }

    private func advanceFromPair() {
        pairAutoAdvanceTask?.cancel()
        pairAutoAdvanceTask = nil
        // When onboarding did not begin (e.g., E2E flows or re-pairing an already-set-up phone), return straight to Thread.
        if !(isDevReplay || isSimulatingPair), !onboarding.record.isBegun {
            life.pairOffer = nil
            pairButtonState = .idle
            onFinished()
            return
        }
        latchFlowStepsIfNeeded()
        let nextStage: Stage = permissionSteps.first.map { .access($0) } ?? .allSet
        transition(to: nextStage, direction: 1) {
            if !isSimulatingPair {
                life.pairOffer = nil
            }
            pairButtonState = .idle
        }
    }

    private func advance(after access: PhoneAccess) {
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
                    await capture.discoverPendant { pairingSince = .now }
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

    private func openIOSSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) {
            UIApplication.shared.open(url)
        }
    }

    // MARK: - Real Mac Pairing Execution (delegated to PairOffer)

    private func runRealPair(_ offer: PairOffer) async {
        guard offer.phase != .pairing else { return }
        Motion.animate(Motion.onboardingButton) { pairButtonState = .loading }
        await offer.run(life: life, sync: sync, onboarding: onboarding)
        if offer.isAllKept {
            Motion.animate(Motion.onboardingApproved) { pairButtonState = .approved }
            await onboarding.refresh()
            #if DEBUG
                if E2E.isOn { return }
            #endif
            // Let the calm Paired state breathe (~2.2 s), or advance immediately if tapped in a rush.
            schedulePairAutoAdvance()
        } else {
            Motion.animate(Motion.standard) { pairButtonState = .idle }
        }
    }
}
