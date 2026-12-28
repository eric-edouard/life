import Foundation
import SourceStore
import Timeline

/// Raw audio of times the owner doesn't keep whole ("My conversations", "Words only"; docs/voice/formats.md,
/// "Raw audio he doesn't keep"). The server says which times those are, never this phone's own idea of his choice. Their
/// pages never go into the raw backup, and leave the phone a day after they came, once their speech was sent. While he keeps
/// everything the server names none, and nothing here runs.
extension Uploader {
    /// How long a page stays here at least: if the computer breaks before it wrote the words down, they can be sent again.
    static let keptBeforeLettingGo: TimeInterval = 86_400
    /// How long a page of a pendant replaced since stays, sent or not: nothing sends its speech any more, and pairing another
    /// computer forgets how far it had come.
    static let keptOfAReplacedPendant: TimeInterval = 7 * 86_400
    /// How long the bytes of a damaged page stay, for a repair.
    static let evidenceKept: TimeInterval = 7 * 86_400
    /// A choice also counts for what was captured this close to it, as on the server (`store/recording-choices.ts`).
    static let nearMillis: Int64 = 2000
    /// The server's stretches, each a little wider; one still going on has no end.
    static func stretches(_ keptLess: [[Int64?]]) -> [ClosedRange<CaptureInstant>] {
        keptLess.compactMap { bounds in
            guard let from = bounds.first ?? nil else { return nil }
            let to = bounds.count > 1 ? bounds[1] : nil
            return CaptureInstant(
                millis: from - nearMillis)...CaptureInstant(millis: to.map { $0 + nearMillis } ?? .max)
        }
    }

    /// Lets go of what may go, and notes the packs that still hold such pages.
    func letGo(_ stretches: [ClosedRange<CaptureInstant>], now: Date = .now) async throws {
        withheldPacks = []
        guard !stretches.isEmpty else { return }
        for device in try await source.devices() {
            // First what a crash cut short: marked as gone, its bytes still there.
            try await source.release(deviceID: device, pages: [])
            for stretch in stretches { try await letGo(stretch, of: device, now: now) }
        }
        for stretch in stretches.map(Self.evidenceStretch) {
            let old = min(stretch.upperBound, CaptureInstant(now.addingTimeInterval(-Self.evidenceKept)))
            if stretch.lowerBound < old { try await source.clearEvidence(recordedIn: stretch.lowerBound...old) }
        }
    }

    private func letGo(_ stretch: ClosedRange<CaptureInstant>, of device: String, now: Date) async throws {
        let pages = try await pages(of: device, in: stretch)
        guard !pages.isEmpty else { return }
        let sent = try state(of: device)?.nextPage ?? 0
        let before = now.addingTimeInterval(-Self.keptBeforeLettingGo)
        let beforeUnsent = now.addingTimeInterval(-Self.keptOfAReplacedPendant)
        let due = pages.filter {
            ($0.index < sent && $0.receivedAt < before) || (device != activeDeviceID && $0.receivedAt < beforeUnsent)
        }.map(\.index)
        if !due.isEmpty {
            try await scanner.dropPlayback(deviceID: device, of: IndexSet(due.map(Int.init)))
            // A pendant replaced since anchors no page after its last one.
            let anchors =
                try await scanner.anchorPages(deviceID: device) + (device == activeDeviceID ? [] : [UInt64(Int64.max)])
            try await source.release(deviceID: device, pages: due, anchors: anchors)
            // The pages not to send are read again: these are among them now.
            heldByDevice.removeValue(forKey: device)
            event("audio.let_go", ["pages": "\(due.count)"])
        }
        let gone = try await source.releasedPages(deviceID: device)
        withheldPacks.formUnion(pages.filter { !gone.contains(Int($0.index)) }.map(\.pack))
    }

    /// When the damage of pages captured in `stretch` is recorded: as they arrive, for a pendant away until then a while after.
    static func evidenceStretch(_ stretch: ClosedRange<CaptureInstant>) -> ClosedRange<CaptureInstant> {
        let (end, isPast) = stretch.upperBound.millis.addingReportingOverflow(Int64(evidenceKept * 1000))
        return stretch.lowerBound...CaptureInstant(millis: isPast ? .max : end)
    }

    /// The pages still here captured in `stretch`, by the timeline's time, or the pendant's for one the timeline gives none
    /// (nothing in it could be read). One with no time at all counts as captured in it.
    private func pages(
        of device: String, in stretch: ClosedRange<CaptureInstant>
    ) async throws -> [SourceStore.HeldPage] {
        let held = try await source.pagesHeld(deviceID: device, maybeCapturedIn: stretch)
        let placed = try await scanner.runs(deviceID: device, of: held.map(\.index))
        return held.filter { page in
            guard let runs = placed[page.index] else {
                return page.deviceTimeMillis <= ClockModel.earliestPlausibleMillis
                    || stretch.contains(CaptureInstant(millis: page.deviceTimeMillis))
            }
            return runs.contains { $0.start <= stretch.upperBound && $0.end >= stretch.lowerBound }
        }
    }
}
