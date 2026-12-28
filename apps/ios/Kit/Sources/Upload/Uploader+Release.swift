import Foundation
import SourceStore
import Timeline

/// Raw audio of times the owner doesn't keep whole ("My conversations", "People who agreed", "Words only"; docs/voice/formats.md,
/// "Raw audio he doesn't keep"). The server says which times those are, never this phone's own idea of his choice. Their
/// pages never go into the raw backup, and leave the phone a day after they came, once their speech was sent. While he keeps
/// everything the server names none, and nothing here runs.
extension Uploader {
    /// How long a page stays here at least: if the computer breaks before it wrote the words down, they can be sent again.
    static let keptBeforeLettingGo: TimeInterval = 86_400
    /// How long the bytes of a damaged page stay, for a repair.
    static let evidenceKept: TimeInterval = 7 * 86_400
    /// A choice also counts for what was captured this close to it, as on the server (`store/recording-choices.ts`).
    static let nearMillis: Int64 = 2000
    /// How far a pendant's clock and the time a page is given may be apart before the page is looked up on its own.
    private static let clockSlackMillis: Int64 = 3_600_000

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
        for stretch in stretches {
            let evidence = min(stretch.upperBound, CaptureInstant(now.addingTimeInterval(-Self.evidenceKept)))
            if stretch.lowerBound < evidence {
                try await source.clearEvidence(recordedIn: stretch.lowerBound...evidence)
            }
            let pages = try await pages(in: stretch)
            guard !pages.isEmpty else { continue }
            if let sent = try state()?.nextPage {
                let before = now.addingTimeInterval(-Self.keptBeforeLettingGo)
                let due = pages.filter { $0.index < sent && $0.receivedAt < before }.map(\.index)
                try await scanner.dropPlayback(of: IndexSet(due.map(Int.init)))
                // Also when none is due: it finishes what a crash cut short.
                try await source.release(deviceID: deviceID, pages: due)
                if !due.isEmpty {
                    // The pages not to send are read again: these are among them now.
                    held = nil
                    event("audio.let_go", ["pages": "\(due.count)"])
                }
            }
            let gone = try await source.releasedPages(deviceID: deviceID)
            withheldPacks.formUnion(pages.filter { !gone.contains(Int($0.index)) }.map(\.pack))
        }
    }

    /// The pages still here captured in `stretch`, by the timeline's time, or the pendant's for one the timeline gives none
    /// (nothing in it could be read). One with no time at all counts as captured in it.
    private func pages(in stretch: ClosedRange<CaptureInstant>) async throws -> [SourceStore.HeldPage] {
        let slack = Self.clockSlackMillis
        let wide =
            stretch.lowerBound.advanced(
                by: -slack)...CaptureInstant(
                millis: stretch.upperBound.millis.addingReportingOverflow(slack).overflow
                    ? .max : stretch.upperBound.millis + slack)
        let held = try await source.pagesHeld(deviceID: deviceID, capturedIn: wide)
        let isPlausible = { (page: SourceStore.HeldPage) in page.deviceTimeMillis > ClockModel.earliestPlausibleMillis }
        let times = held.filter(isPlausible).map(\.deviceTimeMillis)
        var placed: [UInt64: Bool] = [:]
        func note(_ run: PlacedRun) {
            let isIn = run.start <= stretch.upperBound && run.end >= stretch.lowerBound
            placed[run.page] = placed[run.page] == true || isIn
        }
        let timeline = try await scanner.timeline()
        if let first = times.min(), let last = times.max() {
            let around = CaptureInstant(millis: first - slack)..<CaptureInstant(millis: last + slack)
            for span in try await timeline.spans(overlapping: around) { span.runs.forEach(note) }
        }
        for page in held where placed[page.index] == nil && !isPlausible(page) {
            if let run = try await scanner.firstRun(from: page.index), run.page == page.index { note(run) }
        }
        return held.filter { page in
            placed[page.index]
                ?? (!isPlausible(page) || stretch.contains(CaptureInstant(millis: page.deviceTimeMillis)))
        }
    }
}
