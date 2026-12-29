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
        tracker.place(isConnectedHere: isConnectedHere, hasKnownPendant: hasKnownPendant)
    }

    /// Pure read — never writes to disk.
    func isHeldElsewhere(pairing active: PairedLife?, isConnectedHere: Bool, hasKnownPendant: Bool) -> Bool {
        tracker.isHeldElsewhere(
            pairingKey: Self.pairingKey(active),
            isConnectedHere: isConnectedHere,
            hasKnownPendant: hasKnownPendant)
    }

    /// Called once when the pendant transitions to connected here: forgets the in-memory report,
    /// invalidates any in-flight read, and clears the disk note.
    func noteConnectedHere() {
        tracker.noteConnectedHere()
        facts = nil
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
        guard ReportedPendant.shouldRead(isConnectedHere: isConnectedHere), let next else { return }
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
