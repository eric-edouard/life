import AVFoundation
import LifeConnector
import LifeUI
import MacLink
import ServerAPI
import SwiftUI

/// A pairing link the owner is asked to confirm: the voice server, Life, or both. A link could come from anywhere, so
/// nothing is kept until he says so in `PairingCard`. `isFirst`: opened before this phone had a Life, so the pairing
/// turn stays in place of the thread until he is done with it. Its run lives here, not in a card: every card showing it
/// shows the same run, and none starts a second while one decisions.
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

    init?(link: URL) {
        guard let link = PairLink(link: link) else { return nil }
        self.link = link
    }

    var connections: [Connection] { [life == nil ? nil : .life, server == nil ? nil : .server].compactMap(\.self) }

    func half(for connection: Connection) -> PairAttemptState.Half { connection == .life ? .life : .server }

    func address(of connection: Connection) -> String {
        (connection == .life ? life?.origin : server?.server)?.addressWords ?? ""
    }

    var isAllKept: Bool {
        connections.allSatisfy { runs[$0]?.isKept == true }
    }

    /// What this pairing replaces, naming where the phone sends now: a link never repoints the app unseen.
    @MainActor func replaced(life: LifeStore, sync: SyncStore) -> String? {
        let now = [
            self.life.flatMap { _ in life.pairedOrigin.map { "Life at \($0.addressWords)" } },
            server.flatMap { _ in sync.server.map { "the server at \($0.addressWords)" } },
        ].compactMap(\.self)
        guard !now.isEmpty else { return nil }
        return
            "This replaces the pairing this phone has now: \(now.joined(separator: " and ")). Pair only if it moved to the address above."
    }

    func checkLines(for connection: Connection) -> [CheckLine] {
        let run = runs[connection] ?? Run()
        // A step that failed says so (its reason is under the lines); one that passed or waits says what it decisions.
        let host = connection == .life ? "computer" : "server"
        let subject = "Your \(host)"
        var words =
            connection == .life
            ? ["The link is valid", "\(subject) accepts this phone", "Your thread is ready"]
            : ["The link is valid", "\(subject) accepts this phone"]
        if let failed = run.failedAt, words.indices.contains(failed) {
            words[failed] =
                ["The link did not work", "Your \(host) did not accept this phone", "Your thread did not read"][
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
                let ok = try await provesThisPhone()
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
                // Life was already kept, but if its inbox check failed last time, re-check it without re-pairing.
                if connection == .life, runs[.life]?.failedAt != nil {
                    runs[.life]?.failedAt = nil
                    runs[.life]?.reason = nil
                    await life.refresh()
                    checkInbox(life: life)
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
                    checkInbox(life: life)
                    // The questions begin with a first pairing; a re-pairing never begins them again.
                    if !hadLife { onboarding.begin() }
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
    }

    /// Whether this phone proved the link's code to the Mac (`life/pair/1`): true when the offer names no Mac link, or
    /// no Life half whose code it could prove. Throws when the proof could not be made (unreachable, no secret yet).
    private func provesThisPhone() async throws -> Bool {
        guard let macLink = life?.macLink ?? server?.macLink, let code = life?.code else {
            return true
        }
        guard let phoneProof = life?.phoneProof else { return false }
        return try await MacLinkDialer.shared.prove(code: code, phoneProof: phoneProof, to: macLink)
    }

    /// Paired, but the inbox is the first proof: if it did not read, its line fails with why.
    @MainActor private func checkInbox(life: LifeStore) {
        if life.asks.items.value == nil || life.outcome != .works {
            runs[.life]?.failedAt = 2
            runs[.life]?.reason = ConnectionCheck.reason(.life, life.outcome)
        }
    }
}

/// The Mac answered this phone's proof of the link's code (`life/pair/1`) with anything but `ok`: it paired nothing by
/// that code, so neither half of the link is asked anything.
struct MacDidNotPairThisPhone: Error {}

/// The pairing turn's card (the design's "Pairing screen" and "Pair sheet"): before a link, how to get one (the Camera,
/// iOS's own, opens the code on the Mac; or a paste); with one (`LifeStore.pairOffer`), what it names, then its decisions as
/// plan steps that tick in place, then Paired, or Not paired with the reason. A server's token is checked before it is
/// kept and Life's tokens are kept once it approved, so a failed pairing leaves the old one working.
struct PairingCard: View {
    @Environment(SyncStore.self) private var sync
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(\.openURL) private var openURL
    @State private var refusal: String?
    @State private var isScanning = false

    private var phase: PairOffer.Phase { life.pairOffer?.phase ?? .confirming }
    private var runs: [Connection: PairOffer.Run] { life.pairOffer?.runs ?? [:] }

    var body: some View {
        ThreadItemRow(
            title: title, state: .needsYou, icon: .mac,
            line: life.pairOffer.map { offer in offer.connections.map(offer.address).joined(separator: " · ") }
                ?? "Once, takes a minute",
            isOpen: true, canFold: false, isAlone: true, toggle: {}
        ) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if let offer = life.pairOffer {
                    if phase == .confirming { confirm(offer) } else { progress(offer) }
                    VStack(spacing: Metrics.Spacing.m) { buttons(offer) }
                } else {
                    MarkdownView(
                        text: "1. Open Life on your computer.\n2. Scan the code on its last step with the Camera.")
                    if isScanning {
                        InlineQRPreview(isActive: true, onCode: scanned)
                            .aspectRatio(1, contentMode: .fit).clipShape(.rect(cornerRadius: Metrics.Radius.block))
                    } else {
                        Button("Scan QR code") { Task { await startScanning() } }.buttonStyle(.pill(.filled))
                    }
                    PairLinkPaste(refusal: $refusal)
                    if let refusal { Text(refusal).font(.line).foregroundStyle(Palette.muted) }
                }
            }
            .faces(life.pairOffer == nil ? 0 : phase == .confirming ? 1 : 2)
        }
    }

    private func startScanning() async {
        let isAllowed = await AVCaptureDevice.requestAccess(for: .video)
        if isAllowed { isScanning = true } else { refusal = "Allow the camera in iOS Settings to scan." }
    }

    /// Only a pairing link goes on, to `RootView`, which asks before it applies (the same way a paste does).
    private func scanned(_ raw: String) {
        guard let url = URL(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)), PairOffer(link: url) != nil
        else {
            refusal = "That isn’t a Life pairing code."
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
        case _ where life.pairOffer == nil, .confirming: "Pair with your computer"
        case .pairing: "Pairing"
        case .done: isAllKept ? PhoneCopy.paired : PhoneCopy.notPaired
        }
    }

    // MARK: Confirm

    @ViewBuilder private func confirm(_ offer: PairOffer) -> some View {
        if let replaced = offer.replaced(life: life, sync: sync) {
            Text(replaced).font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
        }
    }

    // MARK: Checks

    @ViewBuilder private func progress(_ offer: PairOffer) -> some View {
        ForEach(offer.connections) { connection in
            if offer.connections.count > 1 { Caps(connection.name) }
            CheckLines(lines: offer.checkLines(for: connection))
        }
        if phase == .done {
            ForEach(offer.connections) { connection in
                if let reason = runs[connection]?.reason {
                    Text(
                        reason
                            + (runs[connection]?.isKept == false && hadPairing(connection)
                                ? " Your old pairing still works." : "")
                    )
                    .font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func hadPairing(_ connection: Connection) -> Bool {
        connection == .life ? life.isPaired : sync.isPaired
    }

    // MARK: Buttons

    @ViewBuilder private func buttons(_ offer: PairOffer) -> some View {
        switch phase {
        case .confirming:
            Button(PhoneCopy.pairThisPhone) { offer.start(life: life, sync: sync, onboarding: onboarding) }
                .buttonStyle(.pill(.filled))
                .accessibilityIdentifier(AID.pairConfirm)
            Button(PhoneCopy.cancel) { life.pairOffer = nil }.buttonStyle(.pill(.quiet))
        case .pairing:
            Button(PhoneCopy.pairing) {}.buttonStyle(.pill(.filled, isBusy: true))
            Button(PhoneCopy.cancel) { offer.cancel() }.buttonStyle(.pill(.quiet)).accessibilityIdentifier(
                AID.pairCancel)
        case .done where isAllKept:
            Button(PhoneCopy.done) { life.pairOffer = nil }.buttonStyle(.pill(.filled)).accessibilityIdentifier(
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

/// Paste: only a pairing link goes on, to `RootView`, which asks before it applies (the pairing turn); the token it
/// carries is never drawn. Anything else says so in `refusal`.
struct PairLinkPaste: View {
    @Binding var refusal: String?
    var isLarge: Bool = false
    var onAccepted: () -> Void = {}
    @Environment(\.openURL) private var openURL

    var body: some View {
        let button = PasteButton(payloadType: String.self) { pasted in
            guard let text = pasted.first?.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
            if let url = URL(string: text), PairOffer(link: url) != nil {
                refusal = nil
                onAccepted()
                openURL(url)
            } else {
                refusal = "That isn't a pairing link."
            }
        }
        .buttonBorderShape(.capsule)

        if isLarge {
            button.labelStyle(.titleAndIcon).controlSize(.large)
        } else {
            button.labelStyle(.titleOnly)
        }
    }
}
