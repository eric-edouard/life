import Foundation
import LifeReadState
import LifeTransport
import LifeWire
import Testing

@MainActor
private func makeDefaults() -> UserDefaults {
    let suite = "life.test.hostMove.\(UUID().uuidString)"
    let defaults = UserDefaults(suiteName: suite)!
    defaults.removePersistentDomain(forName: suite)
    return defaults
}

@Test @MainActor func movingStatePersistsAcrossRelaunchAndOfflineOutages() throws {
    let defaults = makeDefaults()
    let origin = try #require(URL(string: "https://old-host.example"))
    let target = PairingTarget(origin: origin, clientID: "client-old")
    let now = Date(timeIntervalSince1970: 1_766_750_000)

    let state = HostMoveState(defaults: defaults)
    state.syncPairing(origin: origin, clientID: "client-old")
    #expect(!state.isMoving)

    // Brief outage alone never triggers moving state.
    state.noteOutage()
    #expect(!state.isMoving)

    // Explicit hostMove.started push or parked header persists moving state.
    state.markMoving(for: target, parkedAt: now, at: now)
    #expect(state.isMoving)
    #expect(state.startedAt == now)

    // Outage while moving preserves moving state.
    state.noteOutage()
    #expect(state.isMoving)

    // App force-quit & relaunch restores moving state for the same pairing.
    let relaunched = HostMoveState(defaults: defaults)
    relaunched.syncPairing(origin: origin, clientID: "client-old")
    #expect(relaunched.isMoving)
    #expect(relaunched.startedAt == now)
    #expect(relaunched.lastConfirmedAt == now)
}

@Test @MainActor func verifiedReplacementClearsMovingStateAndFailedPairingKeepsIt() throws {
    let defaults = makeDefaults()
    let oldOrigin = try #require(URL(string: "https://old-host.example"))
    let newOrigin = try #require(URL(string: "https://new-host.example"))
    let oldTarget = PairingTarget(origin: oldOrigin, clientID: "client-old")

    let state = HostMoveState(defaults: defaults)
    state.syncPairing(origin: oldOrigin, clientID: "client-old")
    state.markMoving(for: oldTarget)
    #expect(state.isMoving)

    // Failed/expired replacement leaves the old pairing intact -> moving state remains active.
    state.syncPairing(origin: oldOrigin, clientID: "client-old")
    #expect(state.isMoving)

    // Verified replacement switches pairing -> moving state clears automatically.
    state.syncPairing(origin: newOrigin, clientID: "client-new")
    #expect(!state.isMoving)
}

@Test @MainActor func cancellationAndResumeOnOriginalHostClearsMovingState() throws {
    let defaults = makeDefaults()
    let origin = try #require(URL(string: "https://old-host.example"))
    let target = PairingTarget(origin: origin, clientID: "client-old")

    let state = HostMoveState(defaults: defaults)
    state.syncPairing(origin: origin, clientID: "client-old")
    state.applyHostHeader("2026-12-26T12:00:00.000Z", for: target)
    #expect(state.isMoving)

    // Original host answers without Life-Host-Moving header (cancelled & resumed) -> clears moving state.
    state.applyHostHeader(nil, for: target)
    #expect(!state.isMoving)

    // Relaunch stays clear.
    let relaunched = HostMoveState(defaults: defaults)
    relaunched.syncPairing(origin: origin, clientID: "client-old")
    #expect(!relaunched.isMoving)
}

@Test @MainActor func hostUpdatesForwardsParkedHeaderAndIgnoresOutages() async throws {
    let defaults = makeDefaults()
    let origin = try #require(URL(string: "https://old-host.example"))
    let paired = PairedLife(target: PairingTarget(origin: origin, clientID: "client-old"), generation: 1)

    let updates = HostUpdates(defaults: defaults)
    let moveState = HostMoveState(defaults: defaults)
    moveState.syncPairing(origin: origin, clientID: "client-old")
    updates.onHostMovingStatus = { [weak moveState] life, movingSince in
        moveState?.applyHostHeader(movingSince, for: life.target)
    }

    // Network outage during refresh never triggers moving state.
    _ = await updates.refresh(paired) { _, _ in throw URLError(.notConnectedToInternet) }
    #expect(!moveState.isMoving)

    // Authenticated parked response enters moving state.
    _ = await updates.refresh(paired) { _, _ in .inactive(nil, hostMovingSince: "2026-12-26T12:00:00.000Z") }
    #expect(moveState.isMoving)

    // Subsequent network outage preserves persisted moving state.
    _ = await updates.refresh(paired) { _, _ in throw URLError(.timedOut) }
    #expect(moveState.isMoving)

    // Original host resumes active (no header) -> clears moving state.
    _ = await updates.refresh(paired) { _, _ in .inactive(nil, hostMovingSince: nil) }
    #expect(!moveState.isMoving)
}
