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
    private var reports: PendantReports
    private(set) var facts: ReportedPendant.Facts?
    private(set) var refreshTick = 0
    private(set) var pairing: PairedLife?

    var isHostAway: Bool { reports.isHostAway }
    var outOfReachReason: String? { reports.outOfReachReason }
    var reported: ReportedPendant? { reports.report }
    var status: PendantButtonStatus { .init(isRecording: facts?.isRecording, isListening: false) }

    init(
        viewer: ReportedPendant.Viewer = PhoneServices.pendantViewer,
        reports: PendantReports = PendantReports(),
        now: Date = .now
    ) {
        self.viewer = viewer
        self.reports = reports
        self.facts = reports.facts(at: now)
    }

    func place(isConnectedHere: Bool, hasKnownPendant: Bool) -> ReportedPendant.Place {
        if isConnectedHere { ElsewhereMemory.clear() }
        return ReportedPendant.place(
            viewer: viewer, isConnectedHere: isConnectedHere,
            hasKnownPendant: hasKnownPendant, reported: reported)
    }

    /// True when the pendant is held by another phone, including after a background relaunch before the first
    /// live read (persisted per pairing). Always false (and clears disk) when connected here.
    func isHeldElsewhere(pairing active: PairedLife?, isConnectedHere: Bool, hasKnownPendant: Bool) -> Bool {
        ElsewhereMemory.isElsewhere(
            pairingKey: Self.pairingKey(active),
            isConnectedHere: isConnectedHere,
            hasKnownPendant: hasKnownPendant,
            viewer: viewer,
            reported: reported)
    }

    private static func pairingKey(_ pairing: PairedLife?) -> String? {
        pairing.map { "\($0.origin.absoluteString)|\($0.clientID ?? "")" }
    }

    func facts(at now: Date, isHostAway extraAway: Bool = false) -> ReportedPendant.Facts? {
        reports.facts(at: now, isHostAway: extraAway)
    }

    /// One read when the app comes forward or pairs. Skipped when the pendant is connected here.
    func refreshOnce(pairing next: PairedLife?, isConnectedHere: Bool) async {
        syncPairing(next)
        if isConnectedHere {
            ElsewhereMemory.clear()
            return
        }
        guard ReportedPendant.shouldRead(isConnectedHere: isConnectedHere), let next else { return }
        if client == nil, let endpoint = try? await LifeStore.sharedSession.pairing(for: next.target) {
            guard !Task.isCancelled, pairing == next else { return }
            client = .pinned(
                .init(server: endpoint.origin.appending(path: "voice"), macLink: endpoint.macLink),
                life: LifeStore.sharedSession)
        }
        facts = reports.facts(at: .now)
        if let client {
            let nextReports = await reports.refreshed(from: client, isConnectedHere: isConnectedHere)
            guard !Task.isCancelled, pairing == next else { return }
            reports = nextReports
            facts = reports.facts(at: .now)
            if !reports.isHostAway {
                let elsewhere = ReportedPendant.place(
                    viewer: viewer, isConnectedHere: false, hasKnownPendant: false, reported: reports.report
                ).isElsewhere
                ElsewhereMemory.record(elsewhere, for: Self.pairingKey(next))
            }
            refreshTick += 1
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
        if pairing != nil { ElsewhereMemory.clear() }
        client = nil
        reports = PendantReports()
        facts = nil
        pairing = next
    }
}
