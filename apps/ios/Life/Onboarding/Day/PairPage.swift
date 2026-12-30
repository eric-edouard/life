import AVFoundation
import LifeUI
import LifeWire
import SwiftUI

/// The first page: this iPhone meets the computer. The code scanned here is his yes; a link opened from elsewhere is
/// shown before anything is kept.
struct PairPage: View {
    /// Connected: the day ahead can be shown.
    let onConnected: () -> Void
    let life: LifeStore
    @Environment(SyncStore.self) private var sync
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.dayPresence) private var presence
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.openURL) private var openURL
    @State private var camera =
        InlineQRPreview.isAvailable ? AVCaptureDevice.authorizationStatus(for: .video) : .restricted
    @State private var scanError: String?
    /// Life itself runs on this computer, so the app can connect without a link. A helper only has the link.
    @State private var isHostHere = false
    @State private var zoomScope = UUID()

    var body: some View {
        DaySwap(id: part, value: (part: part, offer: life.pairOffer)) { shown in
            switch (shown.part, shown.offer) {
            case (.confirm, let offer?): confirm(offer)
            case (.connect, let offer?): connect(offer)
            default:
                if InlineQRPreview.isAvailable {
                    scan
                } else {
                    DayPage(
                        title: "Connect Life",
                        lead: isHostHere
                            ? "On another computer? Paste an app link from your main computer."
                            : PairingDevice.pasteLead
                    ) {
                        LinkPicture(state: .apart)
                    } foot: {
                        if isHostHere { LocalPairButton(life: life, refusal: $scanError) }
                        PairLinkPaste(refusal: $scanError, isLarge: true, isMain: !isHostHere)
                        if let scanError { Text(scanError).font(.line).foregroundStyle(Palette.muted) }
                    }
                    .task { await watchHost() }
                }
            }
        }
        .onChange(of: scenePhase) {
            if scenePhase == .active {
                camera = InlineQRPreview.isAvailable ? AVCaptureDevice.authorizationStatus(for: .video) : .restricted
            }
        }
    }

    /// Life may still be starting on this computer: its button comes as soon as it answers.
    private func watchHost() async {
        while !Task.isCancelled {
            isHostHere = await LocalPairButton.isHostHere()
            do { try await Task.sleep(for: .seconds(2)) } catch { return }
        }
    }

    private enum Part { case code, confirm, connect }

    private var part: Part {
        switch life.pairOffer?.phase {
        case nil: .code
        case .confirming: .confirm
        case .pairing, .done: .connect
        }
    }

    // MARK: The code

    private var scanner: InlineScannerState {
        switch camera {
        case .authorized: .live
        case .notDetermined: .notAsked
        default: .denied
        }
    }

    private var scan: some View {
        DayPage(
            title: scanner == .denied ? "Turn on the camera" : scanError ?? "Point me at your computer",
            lead: scanner == .denied
                ? "The right page opens.\nLife notices when you’re back."
                : scanError == nil ? "Life shows a code on its screen." : "Look for the one in Life’s window."
        ) {
            if scanner == .denied {
                PhoneSettingsPicture(before: "Microphone", change: "Camera", after: "Notifications")
            } else {
                OnboardingPairStage(scannerState: scanner) {
                    InlineQRPreview(
                        isActive: presence.isShown && scanner == .live && door.shown.isEmpty, onCode: scanned)
                }
            }
        } foot: {
            switch scanner {
            case .notAsked: DayButton(title: "Continue") { askCamera() }
            case .denied: DayButton(title: "Open iPhone Settings") { openAppSettings() }
            case .live: EmptyView()
            }
            let otherID = zoomID(zoomScope, "pairOtherOptions")
            DayQuiet(title: "I don’t see a code") { door.open(.pairOtherOptions, zoom: .from(otherID)) }
                .pageZoomSource(otherID)
            if let policy = URL(string: "https://hostedbyme.app/privacy") {
                DayQuiet(title: "Privacy policy") { openURL(policy) }
                    .accessibilityIdentifier(AID.privacyPolicy)
            }
        }
        .motion(Motion.onboardingStep, value: scanner)
    }

    private func askCamera() {
        Task { camera = await AVCaptureDevice.requestAccess(for: .video) ? .authorized : .denied }
    }

    private func scanned(_ raw: String) {
        guard life.pairOffer == nil else { return }
        guard let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
            let offer = PairOffer(link: url)
        else {
            scanError = "That’s another code"
            return
        }
        scanError = nil
        offer.isFirst = !life.isPaired
        life.pairOffer = offer
        // Only a phone that has no Life yet: a scan never repoints a pairing unseen.
        if !life.isPaired, offer.replaced(life: life, sync: sync) == nil { start(offer) }
    }

    // MARK: The pairing

    private func confirm(_ offer: PairOffer) -> some View {
        DayPage(title: "Is this your computer?", lead: "Connect only if you opened this link yourself.") {
            LinkPicture(state: .apart)
        } middle: {
            VStack(spacing: Metrics.Spacing.m) {
                PairingFlowBody(offer: offer, isOnboarding: true, addresses: addresses(of: offer))
            }
        } foot: {
            Button("Connect") { start(offer) }.buttonStyle(.pill(.filled)).accessibilityIdentifier(AID.pairConfirm)
            QuietChip(title: PhoneCopy.cancel) { life.pairOffer = nil }.accessibilityIdentifier(AID.pairCancel)
        }
    }

    private func connect(_ offer: PairOffer) -> some View {
        let isDone = offer.phase == .done
        return DayPage(
            title: !isDone ? "Connecting" : offer.isAllKept ? "You’re connected" : "Not connected yet",
            lead: !isDone
                ? "To \(addresses(of: offer))"
                : offer.isAllKept
                    ? PairingDevice.connected
                    : offer.runs.values.compactMap(\.reason).first ?? "Wake your computer, then try again."
        ) {
            LinkPicture(state: !isDone ? .going : offer.isAllKept ? .together : .apart)
        } foot: {
            if !isDone {
                DayWait(words: "This takes a few seconds")
                QuietChip(title: PhoneCopy.cancel) { offer.cancel() }.accessibilityIdentifier(AID.pairCancel)
            } else if offer.isAllKept {
                Button("Next", action: onConnected).buttonStyle(.pill(.filled))
                    .accessibilityIdentifier(AID.pairDone)
            } else {
                Button(PhoneCopy.tryAgain) { start(offer) }.buttonStyle(.pill(.filled))
                    .accessibilityIdentifier(AID.pairRetry)
                QuietChip(title: PairingDevice.retry) { life.pairOffer = nil }.accessibilityIdentifier(AID.pairCancel)
            }
        }
    }

    private func start(_ offer: PairOffer) {
        offer.start(life: life, sync: sync, onboarding: onboarding)
        Task {
            await offer.task?.value
            guard PhoneServices.needsPhoneSetup, offer.isAllKept else { return }
            async let phone: Void = onboarding.refresh()
            async let computer: Void = onboarding.rereadComputer()
            _ = await (phone, computer)
        }
    }

    /// One address when both halves of the link share it.
    private func addresses(of offer: PairOffer) -> String {
        var seen = Set<String>()
        return offer.connections.map(offer.addressInSentence).filter { seen.insert($0).inserted }
            .joined(separator: " and ")
    }
}

/// Between the pairing and the first page: what is about to happen on this phone.
struct DayIntro: View {
    let start: () -> Void

    var body: some View {
        DayPage(
            title: "Let’s switch on your day",
            lead: "A few quick choices on this \(DestinationCopy.device).\nSkip anything for later."
        ) {
            DayIntroPicture()
        } foot: {
            DayButton(title: "Continue", act: start)
        }
    }
}
