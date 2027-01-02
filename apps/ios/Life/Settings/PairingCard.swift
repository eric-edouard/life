import LifeOnboarding
import LifeReadState
import LifeUI
import LifeWire
import MacLink
import ServerAPI
import SwiftUI

/// A pairing link the owner is asked to confirm: the voice server, Life, or both. A link could come from anywhere, so
/// nothing is kept until he says so in `PairingCard`. `isFirst`: opened before this phone had a Life, so the pairing
/// turn stays in place of the thread until he is done with it. Its run lives here, not in a card: every card showing it
/// shows the same run, and none starts a second while one checks.
@Observable final class PairOffer: Identifiable {
    enum Phase { case confirming, pairing, done }

    /// How far one connection's pairing got: the lines passed, and where and why it failed.
    struct Run {
        var passed = 1
        var failedAt: Int?
        var reason: String?
        var isKept = false
    }

    let id = UUID()
    var isFirst = false
    var phase = Phase.confirming
    var runs: [Connection: Run] = [:]
    var attempt = PairAttemptState()
    /// The run under way, so Cancel can end it.
    private(set) var task: Task<Void, Never>?
    let link: PairLink
    var server: Pairing? { link.server }
    var life: LifePairing? { link.life }

    static var pairingRefusal: String? {
        PairingDevice.refusal
    }

    init?(link: URL) {
        guard let link = PairLink(link: link, destination: PhoneServices.pairingDestination) else { return nil }
        self.link = link
    }

    var connections: [Connection] { [life == nil ? nil : .life, server == nil ? nil : .server].compactMap(\.self) }

    func half(for connection: Connection) -> PairAttemptState.Half { connection == .life ? .life : .server }

    func address(of connection: Connection) -> String {
        (connection == .life ? life?.origin : server?.server)?.addressWords ?? ""
    }

    /// `address(of:)` inside a sentence, where the Mac link reads lowercase.
    func addressInSentence(of connection: Connection) -> String {
        (connection == .life ? life?.origin : server?.server)?.addressWordsInSentence ?? ""
    }

    var isAllKept: Bool {
        connections.allSatisfy { runs[$0]?.isKept == true }
    }

    /// What this pairing replaces, naming where the phone sends now: a link never repoints the app unseen.
    @MainActor func replaced(life: LifeStore, sync: SyncStore) -> String? {
        let now = [
            self.life.flatMap { _ in life.pairedOrigin.map { "Life at \($0.addressWordsInSentence)" } },
            server.flatMap { _ in sync.server.map { "the server at \($0.addressWordsInSentence)" } },
        ].compactMap(\.self)
        guard !now.isEmpty else { return nil }
        let waiting =
            self.life != nil && life.pairedOrigin != nil
            ? " Answers, drafts and files still waiting on this \(DestinationCopy.phone) will be deleted." : ""
        return
            "This replaces the pairing \(PairingDevice.name) has now: \(now.joined(separator: " and ")). Pair only if it moved to the address above.\(waiting)"
    }

    func checkLines(for connection: Connection) -> [CheckLine] {
        let run = runs[connection] ?? Run()
        // A step that failed says so (its reason is under the lines); one that passed or waits says what it checks.
        let host = connection == .life ? "computer" : "server"
        let subject = "Your \(host)"
        var words =
            connection == .life
            ? [GlanceCopy.theLinkIsValid, "\(subject) accepts \(PairingDevice.name)", "Your thread is ready"]
            : [GlanceCopy.theLinkIsValid, "\(subject) accepts \(PairingDevice.name)"]
        if let failed = run.failedAt, words.indices.contains(failed) {
            words[failed] =
                [
                    "The link did not work", "Your \(host) did not accept \(PairingDevice.name)",
                    "Your thread did not read",
                ][
                    failed]
        }
        return CheckLine.lines(
            connection.id, words, passed: run.passed, failedAt: run.failedAt,
            isRunning: phase == .pairing && (!run.isKept || run.failedAt != nil))
    }

    /// Starts `run` as a task Cancel can end; a second start while one runs does nothing.
    @MainActor func start(life: LifeStore, sync: SyncStore, onboarding: OnboardingStore) {
        guard phase != .pairing else { return }
        task = Task { await run(life: life, sync: sync, onboarding: onboarding) }
    }

    /// Ends the run under way and drops the offer's phase back to confirming: a stalled Mac never traps the owner.
    @MainActor func cancel() {
        task?.cancel()
        task = nil
        phase = .confirming
    }

    /// Runs the pairing handshake across every pending connection in the link: one source of truth shared by
    /// `PairingCard` and `OnboardingFlowView`.
    @MainActor func run(life: LifeStore, sync: SyncStore, onboarding: OnboardingStore) async {
        guard phase != .pairing else { return }
        phase = .pairing
        // Keep runs that already succeeded so retrying a failed half never re-spends a consumed pairing code.
        let pending = Set(attempt.pending(from: PairAttemptState.halves(of: link)))
        for connection in connections where pending.contains(half(for: connection)) {
            runs[connection] = Run()
        }
        // A phone that already had a Life is re-pairing: it has met the questions already.
        let hadLife = life.isPaired
        // The Mac takes only a phone that proved the link's code, before either half asks anything of it (mac-link.ts).
        // A proof that succeeded once is kept across retries (Life's sign-in spends the code while keeping the phone id).
        let proof: Result<Bool, any Error>
        if attempt.needsProof(for: link) {
            do {
                let ok = try await provesThisDevice()
                if ok { attempt.hasProved = true }
                proof = .success(ok)
            } catch {
                proof = .failure(error)
            }
        } else {
            proof = .success(true)
        }
        for connection in connections {
            guard !Task.isCancelled else { return }
            let half = half(for: connection)
            guard pending.contains(half) else {
                // Life was already kept, but if its first read failed last time, re-check it without re-pairing.
                if connection == .life, runs[.life]?.failedAt != nil {
                    runs[.life]?.failedAt = nil
                    runs[.life]?.reason = nil
                    await life.refreshForPairing()
                    checkFirstRead(life: life)
                }
                continue
            }
            let step = { (step: PairStep) in
                self.runs[connection]?.passed = step == .accepting ? 1 : 2
                return
            }
            do {
                guard try proof.get() else { throw MacDidNotPairThisPhone() }
                switch connection {
                case .life: if let link = self.life { try await life.pair(link, onStep: step) }
                case .server: if let link = server { try await sync.pair(link, onStep: step) }
                }
                attempt.kept.insert(half)
                runs[connection]?.isKept = true
                runs[connection]?.passed = connection == .life ? 3 : 2
                if connection == .life {
                    checkFirstRead(life: life)
                    Task { await life.vault.keepRecoveryKey() }
                    // Setup begins with a first pairing, and again with another computer. A phone from before setup
                    // existed is never sent through it.
                    if PhoneServices.needsPhoneSetup, !hadLife || onboarding.record.isBegun { onboarding.begin() }
                } else if life.isPaired {
                    Task { await life.refreshSettings() }
                }
            } catch {
                let failure = ConnectionCheck.failure(error)
                let passed = runs[connection]?.passed
                runs[connection]?.failedAt = failure.isLink ? 0 : passed
                runs[connection]?.reason = failure.reason
            }
        }
        guard !Task.isCancelled else { return }
        phase = .done
        // Here, not on a button: setup's button is another view by the time this ends, so its own tap never plays.
        if isAllKept { Haptics.play(.success) }
    }

    /// Whether this phone proved the link's code to the Mac (`life/pair/1`): true when the offer names no Mac link, or
    /// no Life half whose code it could prove. Throws when the proof could not be made (unreachable, no secret yet).
    private func provesThisDevice() async throws -> Bool {
        guard let macLink = life?.macLink ?? server?.macLink, let code = life?.code else {
            return true
        }
        guard let proof = life?.transportProof else { return false }
        return try await MacLinkDialer.shared.prove(code: code, proof: proof, to: macLink)
    }

    /// Paired, but a read is the first proof: if it did not read, its line fails with why.
    @MainActor private func checkFirstRead(life: LifeStore) {
        if life.cards.read.value == nil || life.outcome != .works {
            runs[.life]?.failedAt = 2
            runs[.life]?.reason = ConnectionCheck.reason(.life, life.outcome)
        }
    }
}

/// The Mac answered this phone's proof of the link's code (`life/pair/1`) with anything but `ok`: it paired nothing by
/// that code, so neither half of the link is asked anything.
struct MacDidNotPairThisPhone: Error {}

/// The pairing turn's card (the design's "Pairing screen" and "Pair sheet"): before a link, how to get one (the Camera,
/// iOS's own, opens the code on the Mac; or a paste); with one (`LifeStore.pairOffer`), what it names, then its checks as
/// plan steps that tick in place, then Paired, or Not paired with the reason. A server's token is checked before it is
/// kept and Life's tokens are kept once it approved, so a failed pairing leaves the old one working.
struct PairingCard: View {
    @Environment(SyncStore.self) private var sync
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(\.openURL) private var openURL
    @State private var refusal: String?
    @State private var isScanning = false
    @State private var camera = ScannerCamera()

    private var phase: PairOffer.Phase { life.pairOffer?.phase ?? .confirming }

    var body: some View {
        ThreadItemRow(
            title: title, state: .needsYou, icon: .mac,
            line: life.pairOffer.map { offer in offer.connections.map(offer.address).joined(separator: " · ") }
                ?? "Once, takes a minute",
            isOpen: true, canFold: false, isAlone: true, toggle: {}
        ) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if let offer = life.pairOffer {
                    PairingFlowBody(offer: offer)
                    VStack(spacing: Metrics.Spacing.m) { buttons(offer) }
                } else {
                    if InlineQRPreview.isAvailable {
                        MarkdownView(
                            text: "1. Open Life on your computer.\n2. Scan the code on its last step with the Camera.")
                        if isScanning {
                            InlineQRPreview(isActive: true, onCode: scanned)
                                .aspectRatio(1, contentMode: .fit).clipShape(.rect(cornerRadius: Metrics.Radius.block))
                        } else {
                            Button(action: scan) { camera.label("Scan QR code") }.buttonStyle(.pill(.filled))
                        }
                    }
                    LocalPairButton(life: life, refusal: $refusal)
                    PairLinkPaste(refusal: $refusal)
                    if let refusal = refusal ?? camera.refusal {
                        Text(refusal).font(.line).foregroundStyle(Palette.muted)
                    }
                    PairingPrivacyPolicyLink()
                }
            }
            .faces(life.pairOffer == nil ? 0 : phase == .confirming ? 1 : 2)
        }
        .resumesScan(camera, start: startScanning)
        .onChange(of: life.pairOffer?.id) { camera.leave() }
    }

    private func scan() {
        refusal = nil
        camera.tap(start: startScanning)
    }

    private func startScanning() {
        guard life.pairOffer == nil else { return }
        (isScanning, refusal) = (true, nil)
    }

    /// Only a pairing link goes on, to `RootView`, which asks before it applies (the same way a paste does).
    private func scanned(_ raw: String) {
        guard let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)), PairOffer(link: url) != nil
        else {
            refusal = GlanceCopy.thatIsnTALifePairingCode
            return
        }
        isScanning = false
        refusal = nil
        openURL(url)
    }

    private var isAllKept: Bool {
        life.pairOffer?.isAllKept ?? false
    }

    private var title: String {
        switch phase {
        case _ where life.pairOffer == nil, .confirming: GlanceCopy.pairWithYourComputer
        case .pairing: GlanceCopy.pairing
        case .done: isAllKept ? PhoneCopy.paired : PhoneCopy.notPaired
        }
    }

    // MARK: Buttons

    @ViewBuilder private func buttons(_ offer: PairOffer) -> some View {
        switch phase {
        case .confirming:
            Button(PairingDevice.confirm) { offer.start(life: life, sync: sync, onboarding: onboarding) }
                .buttonStyle(.pill(.filled))
                .accessibilityIdentifier(AID.pairConfirm)
            Button(PhoneCopy.cancel) { life.pairOffer = nil }.buttonStyle(.pill(.quiet))
        case .pairing:
            Button(PhoneCopy.pairing) {}.buttonStyle(.pill(.filled, isBusy: true))
            Button(PhoneCopy.cancel) { offer.cancel() }.buttonStyle(.pill(.quiet)).accessibilityIdentifier(
                AID.pairCancel)
        case .done where isAllKept:
            Button(GlanceCopy.done) { life.pairOffer = nil }.buttonStyle(.pill(.filled)).accessibilityIdentifier(
                AID.pairDone)
        case .done:
            Button(PhoneCopy.tryAgain) { offer.start(life: life, sync: sync, onboarding: onboarding) }
                .buttonStyle(.pill(.filled))
                .accessibilityIdentifier(AID.pairRetry)
            Button(PhoneCopy.cancel) { life.pairOffer = nil }.buttonStyle(.pill(.quiet)).accessibilityIdentifier(
                AID.pairCancel)
        }
    }
}

/// Settings' "Pair with your computer" page: one picture, Scan, and Paste a link instead; hands off to `PairingFlowBody`
/// once a pairing link is open.
struct PairingPage: View {
    @Environment(SyncStore.self) private var sync
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?
    @Environment(\.openURL) private var openURL
    @State private var refusal: String?
    @State private var isScanning = false
    @State private var camera = ScannerCamera()

    private var phase: PairOffer.Phase { life.pairOffer?.phase ?? .confirming }

    var body: some View {
        SettingsPageScaffold(title: title, ask: .computer) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                if let offer = life.pairOffer {
                    PairingFlowBody(offer: offer)
                    VStack(spacing: Metrics.Spacing.m) { buttons(offer) }
                } else if isScanning {
                    InlineQRPreview(isActive: true, onCode: scanned)
                        .aspectRatio(1, contentMode: .fit)
                        .clipShape(.rect(cornerRadius: Metrics.Radius.sheet, style: .continuous))
                    SettingsFailure(text: refusal).multilineTextAlignment(.center).frame(maxWidth: .infinity)
                    Button(PhoneCopy.cancel) {
                        isScanning = false
                        refusal = nil
                    }
                    .buttonStyle(.pill(.quiet))
                } else {
                    LocalPairButton(life: life, refusal: $refusal)
                    if InlineQRPreview.isAvailable {
                        PairComputerPicture(shape: settings?.value?.hostComputer?.computerShape ?? .laptop)
                            .padding(.top, Metrics.Spacing.s)
                        Text("Open Life there and point this iPhone at the square.")
                            .font(.titleLight).foregroundStyle(Palette.muted)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, Metrics.Spacing.s)
                            .fixedSize(horizontal: false, vertical: true)
                        Button(action: scan) { camera.label("Scan") }.buttonStyle(.pill(.filled))
                    }
                    Button("Paste a link instead") { pasteLink() }.buttonStyle(.pill(.quiet))
                    SettingsFailure(text: refusal ?? camera.refusal).multilineTextAlignment(.center)
                        .frame(maxWidth: .infinity)
                    PairingPrivacyPolicyLink()
                }
            }
        }
        .task {
            if InlineQRPreview.isAvailable, life.autoStartPairingScanner, life.pairOffer == nil, !isScanning {
                life.autoStartPairingScanner = false
                scan()
            }
        }
        .resumesScan(camera, start: startScanning)
        .onChange(of: life.pairOffer?.id) { camera.leave() }
    }

    private var title: String {
        switch phase {
        case _ where life.pairOffer == nil, .confirming: GlanceCopy.pairWithYourComputer
        case .pairing: GlanceCopy.pairing
        case .done: (life.pairOffer?.isAllKept ?? false) ? PhoneCopy.paired : PhoneCopy.notPaired
        }
    }

    private func scan() {
        refusal = nil
        camera.tap(start: startScanning)
    }

    private func startScanning() {
        guard life.pairOffer == nil else { return }
        (isScanning, refusal) = (true, nil)
    }

    private func scanned(_ raw: String) {
        guard let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)), PairOffer(link: url) != nil
        else {
            refusal = GlanceCopy.thatIsnTALifePairingCode
            return
        }
        isScanning = false
        refusal = nil
        openURL(url)
    }

    private func pasteLink() {
        let text = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if let url = URL(string: text), PairOffer(link: url) != nil {
            refusal = nil
            openURL(url)
        } else {
            refusal = PairOffer.pairingRefusal ?? "That isn’t a pairing link."
        }
    }

    @ViewBuilder private func buttons(_ offer: PairOffer) -> some View {
        switch phase {
        case .confirming:
            Button(PairingDevice.confirm) { offer.start(life: life, sync: sync, onboarding: onboarding) }
                .buttonStyle(.pill(.filled))
                .accessibilityIdentifier(AID.pairConfirm)
            Button(PhoneCopy.cancel) { life.pairOffer = nil }.buttonStyle(.pill(.quiet))
        case .pairing:
            Button(PhoneCopy.pairing) {}.buttonStyle(.pill(.filled, isBusy: true))
            Button(PhoneCopy.cancel) { offer.cancel() }.buttonStyle(.pill(.quiet)).accessibilityIdentifier(
                AID.pairCancel)
        case .done where offer.isAllKept:
            Button(GlanceCopy.done) { life.pairOffer = nil }.buttonStyle(.pill(.filled)).accessibilityIdentifier(
                AID.pairDone)
        case .done:
            Button(PhoneCopy.tryAgain) { offer.start(life: life, sync: sync, onboarding: onboarding) }
                .buttonStyle(.pill(.filled))
                .accessibilityIdentifier(AID.pairRetry)
            Button(PhoneCopy.cancel) { life.pairOffer = nil }.buttonStyle(.pill(.quiet)).accessibilityIdentifier(
                AID.pairCancel)
        }
    }
}

/// Quiet link to Life's published privacy policy, visible before pairing for users and App Review.
private struct PairingPrivacyPolicyLink: View {
    private static let policy = URL(string: "https://hostedbyme.app/privacy")

    var body: some View {
        if let url = Self.policy {
            Link(destination: url) {
                Text("Privacy policy").font(.line).underline().foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget).contentShape(.rect)
            }
            .accessibilityIdentifier(AID.privacyPolicy)
        }
    }
}

/// Computer showing a QR square, with an iPhone in front framing it in Life's AI colour.
private struct PairComputerPicture: View {
    let shape: ComputerShape
    private static let box = CGSize(width: 306, height: 150)

    var body: some View {
        Canvas { context, size in
            let scale = min(size.width / Self.box.width, size.height / Self.box.height)
            context.translateBy(
                x: (size.width - Self.box.width * scale) / 2, y: (size.height - Self.box.height * scale) / 2)
            context.scaleBy(x: scale, y: scale)
            let drawn = shape == .mini(hasScreen: false) ? .mini(hasScreen: true) : shape
            context.laptop(in: CGRect(x: 44, y: 4, width: 240, height: 158), shape: drawn, cutout: Palette.bg)
            drawQR(in: context, origin: CGPoint(x: 150, y: 40))
            context.block(CGRect(x: 30, y: 40, width: 58, height: 106), radius: 13, Palette.frame)
            context.block(CGRect(x: 35.5, y: 45.5, width: 47, height: 95), radius: 8, Palette.paper)
            for corner in [
                [CGPoint(x: 47, y: 82), CGPoint(x: 47, y: 75), CGPoint(x: 54, y: 75)],
                [CGPoint(x: 71, y: 82), CGPoint(x: 71, y: 75), CGPoint(x: 64, y: 75)],
                [CGPoint(x: 47, y: 104), CGPoint(x: 47, y: 111), CGPoint(x: 54, y: 111)],
                [CGPoint(x: 71, y: 104), CGPoint(x: 71, y: 111), CGPoint(x: 64, y: 111)],
            ] {
                context.line(corner, width: 3.4, Palette.ai)
            }
        }
        .frame(height: Metrics.Settings.pairPicture)
        .frame(maxWidth: .infinity)
        .accessibilityHidden(true)
    }

    private func drawQR(in context: GraphicsContext, origin: CGPoint) {
        for finder in [CGPoint(x: 0, y: 0), CGPoint(x: 36, y: 0), CGPoint(x: 0, y: 36)] {
            let rect = CGRect(x: origin.x + finder.x, y: origin.y + finder.y, width: 17, height: 17)
            context.block(rect, radius: 3, Palette.fg)
            context.block(rect.insetBy(dx: 4, dy: 4), radius: 1, Palette.paper)
            context.block(rect.insetBy(dx: 6, dy: 6), radius: 1, Palette.fg)
        }
        for (x, y) in [
            (18, 0), (24, 0), (30, 0), (18, 6), (24, 6), (30, 6), (0, 18), (12, 18), (18, 18), (24, 18), (30, 18),
            (6, 24), (12, 24), (42, 24), (12, 30), (18, 30), (24, 30), (48, 30), (48, 36), (24, 42), (30, 42),
            (36, 42), (48, 42), (18, 48), (30, 48), (42, 48), (48, 48),
        ] as [(CGFloat, CGFloat)] {
            context.block(CGRect(x: origin.x + x, y: origin.y + y, width: 5.2, height: 5.2), radius: 1.3, Palette.fg)
        }
    }
}
