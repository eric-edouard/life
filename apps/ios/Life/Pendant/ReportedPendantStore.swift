import Incidents
import LifeTransport
import LifeUI
import LifeWire
import Observation
import ServerAPI
import SwiftUI

/// Reads the pendant state reported by the paired computer (`/voice/status/live`), shared by iPhone and Mac.
/// Makes no reads while a pendant is connected here; otherwise reads once on foreground and every 5 s while
/// the pendant is elsewhere and its page is on screen.
@Observable @MainActor final class ReportedPendantStore {
    let viewer: ReportedPendant.Viewer
    private(set) var client: ServerClient?
    private let tracker: ReportedPendantTracker
    private(set) var facts: ReportedPendant.Facts?
    private(set) var refreshTick = 0
    private(set) var pairing: PairedLife?

    var isHostAway: Bool { tracker.isHostAway }
    var outOfReachReason: String? { tracker.outOfReachReason }
    var reported: ReportedPendant? { tracker.reported }
    var status: PendantButtonStatus { .init(isRecording: facts?.isRecording, isListening: false) }

    init(
        viewer: ReportedPendant.Viewer = PhoneServices.pendantViewer,
        reports: PendantReports = PendantReports(),
        now: Date = .now,
        defaults: UserDefaults = .standard
    ) {
        self.viewer = viewer
        self.tracker = ReportedPendantTracker(viewer: viewer, reports: reports, defaults: defaults)
        self.facts = tracker.facts(at: now)
    }

    /// Pure read — never writes to disk.
    func place(isConnectedHere: Bool, hasKnownPendant: Bool) -> ReportedPendant.Place {
        tracker.place(
            pairingKey: Self.pairingKey(pairing),
            isConnectedHere: isConnectedHere, hasKnownPendant: hasKnownPendant)
    }

    /// Pure read — never writes to disk.
    func isHeldElsewhere(pairing active: PairedLife?, isConnectedHere: Bool, hasKnownPendant: Bool) -> Bool {
        tracker.isHeldElsewhere(
            pairingKey: Self.pairingKey(active),
            isConnectedHere: isConnectedHere,
            hasKnownPendant: hasKnownPendant)
    }

    /// Records the latest moment the pendant was connected here (connect, disconnect, or launch if connected).
    func noteLocalConnection(pairing active: PairedLife?, at now: Date = .now) {
        tracker.noteLocalConnection(for: Self.pairingKey(active), at: now)
        refreshTick += 1
    }

    /// Clears the local connection timestamp when the owner forgets the pendant on this phone.
    func forgetLocalConnection(pairing active: PairedLife?) {
        tracker.forgetLocalConnection(for: Self.pairingKey(active))
        refreshTick += 1
    }

    private static func pairingKey(_ pairing: PairedLife?) -> String? {
        pairing.map { "\($0.origin.absoluteString)|\($0.clientID ?? "")" }
    }

    func facts(at now: Date, isHostAway extraAway: Bool = false) -> ReportedPendant.Facts? {
        tracker.facts(at: now, isHostAway: extraAway)
    }

    /// One read when the app comes forward or pairs. Skipped when the pendant is connected here.
    func refreshOnce(pairing next: PairedLife?, isConnectedHere: Bool) async {
        syncPairing(next)
        guard !isConnectedHere, let next else { return }
        if client == nil, let endpoint = try? await LifeStore.sharedSession.pairing(for: next.target) {
            guard !Task.isCancelled, pairing == next else { return }
            client = .pinned(
                .init(server: endpoint.origin.appending(path: "voice"), macLink: endpoint.macLink),
                life: LifeStore.sharedSession)
        }
        facts = tracker.facts(at: .now)
        if let client {
            let snapshot = tracker.reports
            let applied = await tracker.refreshOnce(
                pairingKey: Self.pairingKey(next), isConnectedHere: isConnectedHere
            ) {
                await snapshot.refreshed(from: client, isConnectedHere: isConnectedHere)
            }
            if applied {
                facts = tracker.facts(at: .now)
                refreshTick += 1
            }
        }
    }

    private static let pollEvery: Duration = .seconds(5)

    /// Polls every 5 seconds while visible and not connected here.
    func follow(_ next: PairedLife?, isConnectedHere: Bool, visible: Bool) async {
        syncPairing(next)
        guard visible, !isConnectedHere, let next else { return }
        while !Task.isCancelled {
            await refreshOnce(pairing: next, isConnectedHere: isConnectedHere)
            guard !Task.isCancelled else { return }
            try? await Task.sleep(for: Self.pollEvery)
        }
    }

    private func syncPairing(_ next: PairedLife?) {
        guard next != pairing else { return }
        client = nil
        tracker.syncPairing(Self.pairingKey(next))
        facts = nil
        pairing = next
    }
}
