import AVFoundation
import Capture
import Incidents
import LifeConnector
import LifeUI
import MacLink
import PendantProtocol
import ServerAPI
import SwiftUI

/// Step 0, pairing with the Mac: by its QR code, or the dev replay's stand-in.
extension OnboardingFlowView {
    var isWaitingForQR: Bool {
        if isSimulatingPair { return devPairPhase == .waiting }
        return life.pairOffer == nil
    }

    var pairBodyContent: some View {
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

    var pairTitle: String {
        if isSimulatingPair {
            switch devPairPhase {
            case .waiting: return "Pair with your computer"
            case .confirming: return "Confirm your computer"
            case .pairing: return "Connecting…"
            case .paired: return "Paired with your computer"
            }
        } else if let offer = life.pairOffer {
            switch offer.phase {
            case .confirming: return "Confirm your computer"
            case .pairing: return "Connecting…"
            case .done: return offer.isAllKept ? "Paired with your computer" : "Could not pair"
            }
        } else {
            return "Pair with your computer"
        }
    }

    /// Deduplicates identical hostnames across `.life` and `.voice` connections (e.g. `life.example.com` once).
    func uniqueAddresses(for offer: PairOffer) -> String {
        var seen = Set<String>()
        let unique = offer.connections.map(offer.address).filter { seen.insert($0).inserted }
        return unique.joined(separator: " · ")
    }

    var pairLead: String {
        if isSimulatingPair {
            switch devPairPhase {
            case .waiting: return ""
            case .confirming: return "Connect this iPhone privately\nto your computer."
            case .pairing: return "Checking your link and opening\nyour private thread."
            case .paired: return "Your computer is connected."
            }
        } else if let offer = life.pairOffer {
            // The Mac's address shows once, on the card under this line.
            let addresses = uniqueAddresses(for: offer)
            switch offer.phase {
            case .confirming: return "Connect this iPhone privately\nto your computer."
            case .pairing: return "Checking \(addresses)\nand opening your private thread."
            case .done:
                return offer.isAllKept
                    ? "Your computer is connected."
                    : "Something interrupted the connection.\nYou can try again."
            }
        } else {
            return ""
        }
    }

    var inlineScannerState: InlineScannerState {
        switch cameraAuth {
        case .authorized: .live
        case .notDetermined: .notAsked
        default: .denied
        }
    }

    var isInlineCameraActive: Bool {
        currentStage == .pair
            && stageVisible
            && inlineScannerState == .live
            && !isSimulatingPair
            && life.pairOffer == nil
            && door.shown.isEmpty
    }

    @ViewBuilder var pairStageCenter: some View {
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

    @ViewBuilder var devPairBody: some View {
        DevPairBody(isConfirming: devPairPhase == .confirming, passed: devPairPassedChecks)
    }

    @ViewBuilder func realOfferBody(_ offer: PairOffer) -> some View {
        if offer.phase == .confirming {
            VStack(spacing: Metrics.Spacing.m) {
                OnboardingNoteCard(
                    icon: .shield,
                    title: uniqueAddresses(for: offer),
                    message: "End-to-end encrypted.\nYour data stays on your computer."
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
                    // The sage "Paired" button says it worked; its steps' ticks stay quiet.
                    CheckLines(lines: offer.checkLines(for: connection), passedMark: .done)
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

    @ViewBuilder var pairFooter: some View {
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

    @ViewBuilder var devPairFooter: some View {
        switch devPairPhase {
        case .waiting:
            EmptyView()
        case .confirming:
            OnboardingActionButton(
                title: PhoneCopy.pairThisPhone,
                loadingTitle: PhoneCopy.pairing,
                approvedTitle: PhoneCopy.paired,
                state: pairButtonState
            ) {
                runSimulatedPair()
            }
            OnboardingQuietButton(title: PhoneCopy.cancel, isDisabled: pairButtonState != .idle) {
                swapPairSubstate {
                    devPairPhase = .waiting
                }
            }
        case .pairing, .paired:
            OnboardingActionButton(
                title: PhoneCopy.pairThisPhone,
                loadingTitle: PhoneCopy.pairing,
                approvedTitle: PhoneCopy.paired,
                state: devPairPhase == .paired ? .approved : .loading,
                allowTapWhenApproved: true
            ) {
                if devPairPhase == .paired {
                    advanceFromPair()
                }
            }
            cancelSlot
        }
    }

    /// Where Cancel stood, kept once it goes, so the primary button never moves between Confirm and Paired.
    private var cancelSlot: some View {
        OnboardingQuietButton(title: PhoneCopy.cancel) {}.hidden().accessibilityHidden(true)
    }

    @ViewBuilder func realOfferFooter(_ offer: PairOffer) -> some View {
        switch offer.phase {
        case .confirming:
            OnboardingActionButton(
                title: PhoneCopy.pairThisPhone,
                loadingTitle: PhoneCopy.pairing,
                approvedTitle: PhoneCopy.paired,
                state: pairButtonState
            ) {
                Task { await runRealPair(offer) }
            }
            .accessibilityIdentifier(AID.pairConfirm)
            OnboardingQuietButton(title: PhoneCopy.cancel, isDisabled: pairButtonState != .idle) {
                swapPairSubstate {
                    life.pairOffer = nil
                }
            }
            .accessibilityIdentifier(AID.pairCancel)
        case .pairing:
            OnboardingActionButton(
                title: PhoneCopy.pairThisPhone,
                loadingTitle: PhoneCopy.pairing,
                approvedTitle: PhoneCopy.paired,
                state: .loading
            ) {}
            OnboardingQuietButton(title: PhoneCopy.cancel) { offer.cancel() }
                .accessibilityIdentifier(AID.pairCancel)
        case .done where offer.isAllKept:
            OnboardingActionButton(
                title: "Continue",
                approvedTitle: PhoneCopy.paired,
                state: .approved,
                allowTapWhenApproved: true
            ) {
                advanceFromPair()
            }
            .accessibilityIdentifier(AID.pairDone)
            cancelSlot
        case .done:
            OnboardingActionButton(
                title: PhoneCopy.tryAgain,
                loadingTitle: PhoneCopy.pairing,
                approvedTitle: PhoneCopy.paired,
                state: pairButtonState
            ) {
                Task { await runRealPair(offer) }
            }
            .accessibilityIdentifier(AID.pairRetry)
            OnboardingQuietButton(title: PhoneCopy.cancel) {
                swapPairSubstate {
                    life.pairOffer = nil
                }
            }
            .accessibilityIdentifier(AID.pairCancel)
        }
    }

    // MARK: Pairing actions

    func requestCameraAccess() {
        Task {
            let granted = await AVCaptureDevice.requestAccess(for: .video)
            Motion.animate(Motion.onboardingStep) {
                cameraAuth = granted ? .authorized : .denied
            }
        }
    }

    func handleInlineScanned(_ raw: String) {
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

    func openOtherOptions() {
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

    func runSimulatedPair() {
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
            schedulePairAutoAdvance()
        }
    }

    /// A confirmed state moves on by itself, 1.5 s after the last tick lands; a tap on Paired goes early.
    func schedulePairAutoAdvance() {
        pairAutoAdvanceTask?.cancel()
        pairAutoAdvanceTask = Task {
            try? await Task.sleep(for: .milliseconds(1500))
            guard !Task.isCancelled else { return }
            advanceFromPair()
        }
    }

    func advanceFromPair() {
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

    func runRealPair(_ offer: PairOffer) async {
        guard offer.phase != .pairing else { return }
        Motion.animate(Motion.onboardingButton) { pairButtonState = .loading }
        offer.start(life: life, sync: sync, onboarding: onboarding)
        await offer.task?.value
        if offer.isAllKept {
            Motion.animate(Motion.onboardingApproved) { pairButtonState = .approved }
            await onboarding.refresh()
            schedulePairAutoAdvance()
        } else {
            Motion.animate(Motion.standard) { pairButtonState = .idle }
        }
    }
}
