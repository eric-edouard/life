import Foundation
import PendantProtocol
import SourceStore
import Timeline

/// A single guided exercise. The caller waits for a complete sync before beginning and again before reading.
public struct PendantVoiceSample: Sendable {
    private let store: SourceStore
    private let deviceID: String
    private let seq: Int64

    public static func begin(store: SourceStore, deviceID: String) async throws -> Self {
        try Task.checkCancellation()
        return Self(store: store, deviceID: deviceID, seq: try await store.latestReceiptSeq(deviceID: deviceID))
    }

    /// Receipt order bounds the work. Only capture time decides which sound belongs to the exercise.
    public func audio(in range: Range<CaptureInstant>) async throws -> Data? {
        try Task.checkCancellation()
        guard range.lowerBound.millis > ClockModel.earliestPlausibleMillis, (1...20_000).contains(range.millis)
        else { return nil }
        // Even one record per 20 ms packet fits. Refuse a backlog instead of sampling a prefix.
        let receipts = try await store.pages(deviceID: deviceID, afterSeq: seq, limit: 1025)
        guard let last = receipts.last, receipts.count <= 1024 else { return nil }
        var pages: [AudioPage] = []
        for receipt in receipts {
            try Task.checkCancellation()
            let page: AudioPage
            do {
                page = try AudioPage(receipt)
            } catch {
                return nil
            }
            guard page.deviceMillis > ClockModel.earliestPlausibleMillis else { return nil }
            if page.clockStepMillis != nil {
                guard let stamp = try OmiRecord(decoding: receipt.payload).timestampSeconds,
                    Int64(stamp) * 1000 == page.deviceMillis
                else { return nil }
            }
            if let prior = pages.last {
                guard page.index == prior.index + 1, page.boot == prior.boot, page.deviceMillis >= prior.deviceMillis
                else { return nil }
            }
            pages.append(page)
        }

        let clock: ClockModel
        var margin = CaptureTimeline.continuityToleranceMillis
        guard let kind = DeviceKind(deviceID: deviceID) else { return nil }
        if let step = kind.clockStepMillis {
            // Omi has no ClockSync. Both setting the clock and stamping a completed record truncate to seconds.
            // Keep only records whose entire possible capture interval fits, even when sync brought older audio.
            clock = ClockModel(syncs: [])
            pages = pages.filter { page in
                let duration = Int64(page.packetCount) * CaptureTimeline.packetMillis
                return page.deviceMillis - duration - margin >= range.lowerBound.millis
                    && page.deviceMillis + 2 * step + margin <= range.upperBound.millis
            }
            guard pages.allSatisfy({ !$0.runs.isEmpty }) else { return nil }
        } else {
            guard let first = pages.first else { return nil }
            let syncs = try await store.clockSyncs(deviceID: deviceID, from: first.index, limit: 17)
            guard syncs.count <= 16 else { return nil }
            var anchors: [ClockAnchor] = []
            for sync in syncs {
                try Task.checkCancellation()
                let key = PageKey(deviceID: deviceID, index: sync.firstPageIndex)
                if let stored = try await store.page(key) {
                    let page: AudioPage
                    do {
                        page = try AudioPage(stored)
                    } catch {
                        continue
                    }
                    if let anchor = ClockAnchor(page) { anchors.append(anchor) }
                }
            }
            clock = ClockModel(syncs: syncs, anchors: anchors)
            for page in pages where !page.runs.isEmpty {
                guard let drift = clock.errorBound(deviceMillis: page.deviceMillis, pageIndex: page.index) else {
                    return nil
                }
                margin = max(margin, drift + CaptureTimeline.continuityToleranceMillis)
            }
        }

        guard range.millis > 2 * margin else { return nil }
        let safe = range.lowerBound.advanced(by: margin)..<range.upperBound.advanced(by: -margin)
        let spans = CaptureTimeline.spans(pages: pages, clock: clock)
        guard spans.count == 1, let span = spans.first, let cut = Self.clip(span, to: safe) else { return nil }
        let source = SourceAudio(store: store, deviceID: deviceID, spans: [cut])
        try Task.checkCancellation()
        let decoded = try await source.samples(cut.interval)
        try Task.checkCancellation()
        // SourceAudio rereads packets. A replacement during the read invalidates the timing proof.
        guard decoded.gaps.isEmpty, try await store.latestReceiptSeq(deviceID: deviceID) == last.seq else { return nil }
        try Task.checkCancellation()
        let recording = try DictationRecording()
        try recording.append(decoded.samples)
        let audio = try recording.finish()
        try Task.checkCancellation()
        return audio
    }

    private static func clip(_ span: CaptureSpan, to range: Range<CaptureInstant>) -> CaptureSpan? {
        var span = span
        let start = range.lowerBound
        let end = range.upperBound
        // Decode only complete packets inside the cut, including decoder warm-up. Playback normally
        // fills short holes with silence and ignores decode errors before the cut.
        let packet = CaptureTimeline.packetMillis
        var kept: [PlacedRun] = []
        for run in span.runs where run.end > start && run.start < end {
            let skip = max(0, run.start.distance(to: start) + packet - 1) / packet
            let count = min(Int64(run.packets.count), run.start.distance(to: end) / packet)
            guard skip < count else { continue }
            let placed = run.start.advanced(by: skip * packet)
            if let prior = kept.last, prior.end != placed { return nil }
            let first = run.packets.lowerBound
            kept.append(PlacedRun(page: run.page, packets: (first + Int(skip))..<(first + Int(count)), start: placed))
        }
        guard let first = kept.first, let final = kept.last else { return nil }
        span.runs = kept
        span.interval = first.start..<final.end
        return span
    }
}
