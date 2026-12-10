import LifeWire
import LifeOnboarding
import CaptureTypes
import AVFoundation
import Capture
import Incidents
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
            case .waiting: return GlanceCopy.pairWithYourComputer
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
            return GlanceCopy.pairWithYourComputer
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
        VStack(alignment: offer.phase == .confirming ? .center : .leading, spacing: Metrics.Spacing.m) {
            PairingFlowBody(offer: offer, isOnboarding: true, addresses: uniqueAddresses(for: offer))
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
                    ActionPill(isCompact: false, title: "Allow camera", action: requestCameraAccess)
                case .denied:
                    ActionPill(isCompact: false, title: GlanceCopy.openSettings, action: openIOSSettings)
                case .live:
                    EmptyView()
                }
                QuietChip(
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
            ActionPill(
                isCompact: false,
                title: PhoneCopy.pairThisPhone,
                loadingTitle: PhoneCopy.pairing,
                approvedTitle: PhoneCopy.paired,
                state: pairButtonState
            ) {
                runSimulatedPair()
            }
            QuietChip(title: PhoneCopy.cancel, isDisabled: pairButtonState != .idle) {
                swapPairSubstate {
                    devPairPhase = .waiting
                }
            }
        case .pairing, .paired:
            ActionPill(
                isCompact: false,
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
        QuietChip(title: PhoneCopy.cancel) {}.hidden().accessibilityHidden(true)
    }

    @ViewBuilder func realOfferFooter(_ offer: PairOffer) -> some View {
        switch offer.phase {
        case .confirming:
            ActionPill(
                isCompact: false,
                title: PhoneCopy.pairThisPhone,
                loadingTitle: PhoneCopy.pairing,
                approvedTitle: PhoneCopy.paired,
                state: pairButtonState
            ) {
                Task { await runRealPair(offer) }
            }
            .accessibilityIdentifier(AID.pairConfirm)
            QuietChip(title: PhoneCopy.cancel, isDisabled: pairButtonState != .idle) {
                swapPairSubstate {
                    life.pairOffer = nil
                }
            }
            .accessibilityIdentifier(AID.pairCancel)
        case .pairing:
            ActionPill(
                isCompact: false,
                title: PhoneCopy.pairThisPhone,
                loadingTitle: PhoneCopy.pairing,
                approvedTitle: PhoneCopy.paired,
                state: .loading
            ) {}
            QuietChip(title: PhoneCopy.cancel) { offer.cancel() }
                .accessibilityIdentifier(AID.pairCancel)
        case .done where offer.isAllKept:
            ActionPill(
                isCompact: false,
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
            ActionPill(
                isCompact: false,
                title: PhoneCopy.tryAgain,
                loadingTitle: PhoneCopy.pairing,
                approvedTitle: PhoneCopy.paired,
                state: pairButtonState
            ) {
                Task { await runRealPair(offer) }
            }
            .accessibilityIdentifier(AID.pairRetry)
            QuietChip(title: PhoneCopy.cancel) {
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
                inlineScanError = GlanceCopy.thatIsnTALifePairingCode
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

    /// A confirmed state moves on by itself, 1.5 s after the last tick lands; a tap on Paired goes early.
    func schedulePairAutoAdvance() {
        flow.cancel(.pairAdvance)
        flow.perform(.pairAdvance) {
            guard await flow.pause(.simulatedFinished) else { return }
            guard !Task.isCancelled else { return }
            advanceFromPair()
        }
    }

    func advanceFromPair() {
        flow.cancel(.pairAdvance)
        // When onboarding did not begin (e.g., E2E flows or re-pairing an already-set-up phone), return straight to Thread.
        if !(isDevReplay || isSimulatingPair), !onboarding.record.isBegun {
            life.pairOffer = nil
            pairButtonState = .idle
            onFinished()
            return
        }
        latchFlowStepsIfNeeded()
        let nextStage: OnboardingStage = permissionSteps.first.map { .access($0) } ?? .allSet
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
