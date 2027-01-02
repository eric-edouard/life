import LifeActions
import LifeNavigation
import LifeThreadState
import LifeTransport
import LifeUI
import LifeWire
import MacLink
import SwiftUI

/// The page holds only the face of a saved card. The one tap reads its secret directly into the Mac link request.
struct PurchaseCard: View {
    let ask: RequestThreadItem
    let card: RequestForOwner
    let vault: BrowserTurnSavedCards
    let later: () -> Void
    let decline: (String) -> Void
    let pairing: () -> PairedLife?
    let canPay: () -> Bool
    let post: (PurchaseApproval, String, PairingTarget) async throws -> PurchaseApproval.Outcome
    let refresh: () async -> Void
    @Environment(ThreadRequests.self) private var cards
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.scenePhase) private var phase
    @State private var choices: [SavedCard] = []
    @State private var selected: SavedCard?
    @State private var paired: PairedLife?
    @State private var expired = false
    @State private var isOpen = false
    @State private var paidWith: String?
    @State private var notice: String?
    @State private var paidAt: Date?

    private var key: String { "purchase.\((paired ?? pairing())?.clientID ?? "").\(card.ref)" }
    private var step: PurchaseAttempts.Step { PurchaseAttempts.shared.step(key) }
    private var isPhone: Bool { PhoneServices.canUnlockComputer }
    private var busy: Bool { step == .reading || step == .paying }
    private var result: PurchaseApproval.Outcome? {
        if let proof = ask.closed?.purchaseResult {
            switch proof.outcome {
            case .paid: return .paid
            case .bankCheck: return .bankCheck
            case .hand: return .hand
            case .unknown:
                // The thread uses unknown even while the initial POST is in flight and on hand-over.
                if step == .paying { return nil }
                if step == .finished(.hand) { return .hand }
                if step == .finished(.paid) { return .paid }
                return .unknown
            }
        }
        if case .finished(let outcome) = step { return outcome }
        return nil
    }

    var body: some View {
        PurchasePage(
            order: card.purchase, result: result,
            open: !expired && ask.isAnswerable && (card.deadline ?? .distantPast) > vault.now(),
            isPhone: isPhone, busy: busy,
            blocked: !canPay() || paired?.clientID == nil || paired != pairing(),
            waiting: cards.isQueued(card.ref),
            canDecline: drop != nil, choices: choices.map(\.face), selected: selected?.face,
            notice: notice, paidAt: ask.closed?.purchaseResult?.at ?? paidAt, paidWith: paidWith,
            biometry: PhoneBiometry.current.sensor.rawValue,
            choose: { face in
                selected = choices.first { $0.face == face }
                notice = nil
            }, act: perform
        )
        .opacity(phase == .active ? 1 : 0)
        .onAppear {
            isOpen = true
            if paired == nil { paired = pairing() }
            reload()
        }
        .onDisappear { isOpen = false }
        .task(id: phase == .active && result == .bankCheck) { await waitForBank() }
        .onChange(of: vault.additions()) { reload() }
        .onChange(of: phase) { if phase == .active { reload() } }
        .task(id: card.deadline) { await watchDeadline() }
    }

    private func waitForBank() async {
        guard result == .bankCheck, phase == .active else { return }
        let interval = Duration.seconds(5)
        while !Task.isCancelled {
            do { try await Task.sleep(for: interval) } catch { return }
            guard isOpen, paired == pairing() else { return }
            await refresh()
        }
    }

    private func watchDeadline() async {
        guard let deadline = card.deadline, deadline > vault.now() else { return }
        let remaining = Duration.seconds(deadline.timeIntervalSince(vault.now()))
        do { try await Task.sleep(for: remaining) } catch { return }
        if !Task.isCancelled { expired = true }
    }

    private func reload() {
        guard isPhone, !busy, result == nil else { return }
        let saved = vault.saved.list()
        if let selected, !saved.contains(selected) {
            self.selected = nil
            notice = "This card changed. Choose a card again."
        } else if selected == nil, choices.isEmpty {
            selected = saved.first
        }
        choices = saved
    }

    private var drop: RequestForOwner.Option? {
        card.options.first { $0.pays != true && card.isDrop($0) }
            ?? card.options.first { $0.pays != true && ($0.plainNo == true || $0.role == .decline) }
    }

    private func perform(_ action: PurchasePage.Action) {
        guard isPhone else { return }
        switch action {
        case .pay: if let order = card.purchase { pay(order) }
        case .bring: door?.open(.vault(.loginSources), zoom: .system)
        case .type: door?.open(.vault(.addCard), zoom: .system)
        case .later: later()
        case .decline: if let drop { decline(drop.id) }
        case .computer:
            if let order = card.purchase {
                door?.open(
                    .computer(.browserTurn(BrowserTurnPresentation(card: card, site: order.checkout.seller))),
                    zoom: .system)
            }
        }
    }

    private func pay(_ order: Purchase) {
        guard isPhone, step == .ready, let selected, let paired, paired.clientID != nil, let door else { return }
        let attempt = key
        notice = nil
        let submit: (PurchaseApproval) async throws -> PurchaseApproval.Outcome = { approval in
            try await post(approval, order.browser, paired.target)
        }
        Task {
            await PurchaseAttempts.shared.pay(
                card, key: attempt, now: vault.now,
                isCurrent: {
                    guard isOpen, self.selected == selected, pairing() == paired, canPay(),
                        !cards.isQueued(card.ref), cards.latestRef(from: card.ref) == card.ref,
                        let live = cards.askOnAMatter(card.ref), live.isAnswerable,
                        live.requestForOwner?.cardVersion == card.cardVersion
                    else { return false }
                    return vault.saved.list().contains(selected)
                },
                read: {
                    await vault.saved.card(
                        selected, reason: "Pay \(order.total) to \(order.checkout.seller)", now: vault.now())
                }, post: submit)
            guard pairing() == paired else { return }
            switch PurchaseAttempts.shared.step(attempt) {
            case .finished(let outcome):
                if outcome == .paid { paidAt = vault.now() }
                paidWith = selected.face.name
                if outcome == .hand && isOpen {
                    door.open(
                        .computer(.browserTurn(BrowserTurnPresentation(card: card, site: order.checkout.seller))),
                        zoom: .system)
                }
                await refresh()
            case .ready:
                reload()
                notice = "Nothing was sent. Check the card and try again."
            default: break
            }
        }
    }
}
