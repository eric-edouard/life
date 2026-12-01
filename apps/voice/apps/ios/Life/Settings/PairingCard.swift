import LifeConnector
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
}

/// The Mac answered this phone's proof of the link's code (`life/pair/1`) with anything but `ok`: it paired nothing by
/// that code, so neither half of the link is asked anything.
struct MacDidNotPairThisPhone: Error {}

extension URL {
    /// A server as the owner reads it: its host, and its port when it isn't the usual one.
    var addressWords: String { [host(), port.map(String.init)].compactMap(\.self).joined(separator: ":") }
}

/// The pairing turn's card (the design's "Pairing screen" and "Pair sheet"): before a link, how to get one (the Camera,
/// iOS's own, opens the code on the Mac; or a paste); with one (`LifeStore.pairOffer`), what it names, then its checks as
/// plan steps that tick in place, then Paired, or Not paired with the reason. A server's token is checked before it is
/// kept and Life's tokens are kept once it approved, so a failed pairing leaves the old one working.
struct PairingCard: View {
    @Environment(SyncStore.self) private var sync
    @Environment(LifeStore.self) private var life
    @Environment(OnboardingStore.self) private var onboarding
    @State private var refusal: String?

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
                    PairLinkPaste(refusal: $refusal)
                    if let refusal { Text(refusal).font(.line).foregroundStyle(Palette.muted) }
                }
            }
            .faces(life.pairOffer == nil ? 0 : phase == .confirming ? 1 : 2)
        }
    }

    private var isAllKept: Bool {
        guard let offer = life.pairOffer else { return false }
        return offer.connections.allSatisfy { runs[$0]?.isKept == true }
    }

    private var title: String {
        switch phase {
        case _ where life.pairOffer == nil, .confirming: "Pair with your computer"
        case .pairing: "Pairing"
        case .done: isAllKept ? "Paired" : "Not paired"
        }
    }

    // MARK: Confirm

    @ViewBuilder private func confirm(_ offer: PairOffer) -> some View {
        if let replaced = replaced(offer) {
            Text(replaced).font(.line).foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
        }
    }

    /// What this pairing replaces, naming where the phone sends now: a link never repoints the app unseen.
    private func replaced(_ offer: PairOffer) -> String? {
        let now = [
            offer.life.flatMap { _ in life.pairedOrigin.map { "Life at \($0.addressWords)" } },
            offer.server.flatMap { _ in sync.server.map { "the server at \($0.addressWords)" } },
        ].compactMap(\.self)
        guard !now.isEmpty else { return nil }
        return
            "This replaces the pairing this phone has now: \(now.joined(separator: " and ")). Pair only if it moved to the address above."
    }

    // MARK: Checks

    @ViewBuilder private func progress(_ offer: PairOffer) -> some View {
        ForEach(offer.connections) { connection in
            if offer.connections.count > 1 { Caps(connection.name) }
            CheckLines(lines: lines(connection))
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

    private func lines(_ connection: Connection) -> [CheckLine] {
        let run = runs[connection] ?? PairOffer.Run()
        // A step that failed says so (its reason is under the lines); one that passed or waits says what it checks.
        let host = connection == .life ? "computer" : "server"
        var words =
            connection == .life
            ? ["The link is valid", "Your computer accepts this phone", "Your thread reads"]
            : ["The link is valid", "Your server accepts this phone"]
        if let failed = run.failedAt, words.indices.contains(failed) {
            words[failed] =
                ["The link did not work", "Your \(host) did not accept this phone", "Your thread did not read"][
                    failed]
        }
        return CheckLine.lines(
            connection.id, words, passed: run.passed, failedAt: run.failedAt,
            isRunning: phase == .pairing && (!run.isKept || run.failedAt != nil))
    }

    // MARK: Buttons

    @ViewBuilder private func buttons(_ offer: PairOffer) -> some View {
        switch phase {
        case .confirming:
            Button("Pair this phone") { Task { await pair(offer) } }.buttonStyle(.pill(.filled))
                .accessibilityIdentifier(AID.pairConfirm)
            Button("Cancel") { life.pairOffer = nil }.buttonStyle(.pill(.quiet))
        case .pairing:
            Button("Pairing…") {}.buttonStyle(.pill(.filled, isBusy: true))
        case .done where isAllKept:
            Button("Done") { life.pairOffer = nil }.buttonStyle(.pill(.filled)).accessibilityIdentifier(AID.pairDone)
        case .done:
            Button("Try again") { Task { await pair(offer) } }.buttonStyle(.pill(.filled)).accessibilityIdentifier(
                AID.pairRetry)
            Button("Cancel") { life.pairOffer = nil }.buttonStyle(.pill(.quiet)).accessibilityIdentifier(
                AID.pairCancel)
        }
    }

    // MARK: Pairing

    private func pair(_ offer: PairOffer) async {
        guard offer.phase != .pairing else { return }
        offer.phase = .pairing
        // Keep runs that already succeeded so retrying a failed half never re-spends a consumed pairing code.
        let pending = Set(offer.attempt.pending(from: PairAttemptState.halves(of: offer.link)))
        for connection in offer.connections where pending.contains(offer.half(for: connection)) {
            offer.runs[connection] = PairOffer.Run()
        }
        // A phone that already had a Life is re-pairing: it has met the questions already.
        let hadLife = life.isPaired
        // The Mac takes only a phone that proved the link's code, before either half asks anything of it (mac-link.ts).
        // A proof that succeeded once is kept across retries (Life's sign-in spends the code while keeping the phone id).
        let proof: Result<Bool, any Error>
        if offer.attempt.needsProof(for: offer.link) {
            do {
                let ok = try await provesThisPhone(offer)
                if ok { offer.attempt.hasProved = true }
                proof = .success(ok)
            } catch {
                proof = .failure(error)
            }
        } else {
            proof = .success(true)
        }
        for connection in offer.connections {
            let half = offer.half(for: connection)
            guard pending.contains(half) else {
                // Life was already kept, but if its inbox check failed last time, re-check it without re-pairing.
                if connection == .life, offer.runs[.life]?.failedAt != nil {
                    offer.runs[.life]?.failedAt = nil
                    offer.runs[.life]?.reason = nil
                    await life.refresh()
                    checkInbox(offer)
                }
                continue
            }
            let step = { (step: PairStep) in
                offer.runs[connection]?.passed = step == .accepting ? 1 : 2
                return
            }
            do {
                guard try proof.get() else { throw MacDidNotPairThisPhone() }
                switch connection {
                case .life: if let link = offer.life { try await life.pair(link, onStep: step) }
                case .server: if let link = offer.server { try await sync.pair(link, onStep: step) }
                }
                offer.attempt.kept.insert(half)
                offer.runs[connection]?.isKept = true
                offer.runs[connection]?.passed = connection == .life ? 3 : 2
                if connection == .life {
                    checkInbox(offer)
                    // The questions begin with a first pairing; a re-pairing never begins them again.
                    if !hadLife { onboarding.begin() }
                }
            } catch {
                let failure = ConnectionCheck.failure(error)
                let passed = offer.runs[connection]?.passed
                offer.runs[connection]?.failedAt = failure.isLink ? 0 : passed
                offer.runs[connection]?.reason = failure.reason
            }
        }
        offer.phase = .done
    }

    /// Whether this phone proved the link's code to the Mac (`life/pair/1`): true when the offer names no Mac link, or
    /// no Life half whose code it could prove. Throws when the proof could not be made (unreachable, no secret yet).
    private func provesThisPhone(_ offer: PairOffer) async throws -> Bool {
        guard let macLink = offer.life?.macLink ?? offer.server?.macLink, let code = offer.life?.code else {
            return true
        }
        return try await MacLinkDialer.shared.prove(code: code, to: macLink)
    }

    /// Paired, but the inbox is the first proof: if it did not read, its line fails with why.
    private func checkInbox(_ offer: PairOffer) {
        if life.items.value == nil || life.outcome != .works {
            offer.runs[.life]?.failedAt = 2
            offer.runs[.life]?.reason = ConnectionCheck.reason(.life, life.outcome)
        }
    }
}
