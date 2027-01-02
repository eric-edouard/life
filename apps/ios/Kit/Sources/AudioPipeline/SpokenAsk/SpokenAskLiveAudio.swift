import Foundation
import PendantProtocol
import Timeline

/// Live pendant audio buffer and packet helpers shared by spoken-ask triggers: bounded volatile pre-roll,
/// timestamped packet merging, deduplication, quiet/dictation filtering, gap/loss checks, retained chunks,
/// Ogg Opus muxing, and PCM decoding.
///
/// A plain `Sendable` value type held inside the owning controller's lock so every combined pre-roll and active-ask
/// read-then-act stays atomic under a single lock.
public struct SpokenAskLiveAudio: Sendable {
    /// Non-blocking phone quiet guard preventing active dictation and stored quiet ranges from entering pre-roll,
    /// live previews, retained chunks, or verified fast-path audio.
    public struct QuietGuard: Sendable {
        public let isActiveDictation: @Sendable (Date) -> Bool
        public let quietRanges: @Sendable (Range<CaptureInstant>) -> [Range<CaptureInstant>]

        @preconcurrency
        public init(
            isActiveDictation: @escaping @Sendable (Date) -> Bool,
            quietRanges: @escaping @Sendable (Range<CaptureInstant>) -> [Range<CaptureInstant>]
        ) {
            self.isActiveDictation = isActiveDictation
            self.quietRanges = quietRanges
        }
    }

    /// Retained trigger and ask audio with actual packet-bounded `from`..`to` for later verification.
    public struct RetainedAudio: Equatable, Sendable {
        public let packets: [Data]
        public let from: Date
        public let to: Date
        public let audioStart: Date
        public let audioEnd: Date
    }

    /// One contiguous timestamped run of deduplicated live packets for later speech-end seeding.
    public struct RetainedChunk: Equatable, Sendable {
        public let start: Date
        public let packets: [Data]
    }

    struct Bounds: Sendable {
        let from: Date
        let to: Date
        let audioStart: Date
        let audioEnd: Date
    }

    struct PageStamp: Hashable, Sendable {
        let pageIndex: UInt64
        let deviceTimeMillis: Int64
    }

    struct TimedPacket: Sendable {
        let startMs: Int64
        let endMs: Int64
        /// Receipt-derived earliest start for this packet (`receivedAt - remainingDuration`).
        let receiptFrom: Date
        let receivedAt: Date
        let pageStamp: PageStamp?
        /// Which boot of the pendant wrote it, and that boot's uptime when it starts.
        let boot: UInt64?
        let uptimeMs: Int64?
        let data: Data
    }

    enum ObservedPage: Sendable {
        case activeDictation(deviceTimeMillis: Int64, pageEndMs: Int64)
        case packets(
            timed: [TimedPacket],
            pageStamp: PageStamp?,
            pageEndMs: Int64,
            isFreshForPreRoll: Bool,
            quietDrop: Int64?
        )
    }

    /// Maximum volatile live audio kept in RAM before detection.
    public static let maxPreRollSeconds: TimeInterval = 4.0
    /// Reject device timestamps running implausibly ahead of `receivedAt`.
    public static let maxFutureSkewSeconds: TimeInterval = 2.0
    /// Reject historical catch-up pages already older than the volatile tail when received.
    public static let maxPreRollLagSeconds: TimeInterval = 4.0
    /// Total lost audio (above normal single-packet jitter) tolerated across one verified request, and before the wake.
    public static let maxLostMillis: Int64 = 200

    static let packetSeconds = Double(DeviceKind.packetMillis) / 1000.0
    private static let maxPreRollMillis = Int64(maxPreRollSeconds * 1000)

    private(set) var preRoll: [TimedPacket] = []
    private var pageCounts: [PageStamp: Int] = [:]

    public init() {}

    var preRollCount: Int { preRoll.count }

    mutating func clearPreRoll() {
        preRoll.removeAll()
        pageCounts.removeAll()
    }

    mutating func appendToPreRoll(
        _ timed: [TimedPacket], pageStamp: PageStamp?, isFreshForPreRoll: Bool,
        keeping millis: Int64 = maxPreRollMillis, keepPredecessor: Bool = false
    ) {
        guard isFreshForPreRoll, !timed.isEmpty else { return }
        if let pageStamp, pageCounts[pageStamp] != nil { return }
        let added = Self.insertNonOverlapping(timed, into: &preRoll)
        guard added > 0, let newest = preRoll.last else { return }
        if let pageStamp { pageCounts[pageStamp] = added }
        // Only touch evicted packets. A page may straddle the floor or arrive out of order.
        let floor = newest.endMs - millis
        let expired = preRoll.prefix { $0.startMs < floor }.count
        let drop = expired - (keepPredecessor ? 1 : 0)
        guard drop > 0 else { return }
        for packet in preRoll.prefix(drop) {
            guard let stamp = packet.pageStamp, let count = pageCounts[stamp] else { continue }
            pageCounts[stamp] = count == 1 ? nil : count - 1
        }
        preRoll.removeFirst(drop)
    }

    func preRollPackets(afterCutoffSeconds cutoffSeconds: TimeInterval, guard quiet: QuietGuard?) -> [TimedPacket] {
        Self.nonQuiet(preRoll.filter { Double($0.endMs) / 1000.0 > cutoffSeconds }, guard: quiet)
    }

    /// Deduplicated contiguous packet runs from `cutoffSeconds` onward across optional active packets and pre-roll.
    func retainedChunks(
        since cutoffSeconds: TimeInterval, activePackets: [TimedPacket]?, guard quiet: QuietGuard?
    ) -> [RetainedChunk] {
        var merged: [TimedPacket] = []
        var seen: Set<PageStamp> = []
        if let activePackets {
            let kept = Self.nonQuiet(
                activePackets.filter { Double($0.endMs) / 1000.0 > cutoffSeconds }, guard: quiet)
            _ = Self.mergeSeed(kept, into: &merged, seenPages: &seen)
        }
        let tail = preRollPackets(afterCutoffSeconds: cutoffSeconds, guard: quiet)
        _ = Self.mergeSeed(tail, into: &merged, seenPages: &seen)
        return Self.contiguousChunks(from: merged)
    }

    /// Validates timestamps and applies the quiet guard off-lock before mutating state under lock.
    static func prepareObserved(
        packets: [Data], deviceTimeMillis: Int64, receivedAt: Date, pageIndex: UInt64?, boot: UInt64?,
        uptimeMillis: Int64?, guard quiet: QuietGuard?
    ) -> ObservedPage? {
        guard !packets.isEmpty, receivedAt.timeIntervalSince1970.isFinite else { return nil }
        let (durationMs, mulOverflow) = Int64(packets.count).multipliedReportingOverflow(
            by: DeviceKind.packetMillis)
        let (pageEndMs, addOverflow) = deviceTimeMillis.addingReportingOverflow(durationMs)
        guard deviceTimeMillis > ClockModel.earliestPlausibleMillis, !mulOverflow, !addOverflow else { return nil }
        let pageEnd = Date(timeIntervalSince1970: Double(pageEndMs) / 1000.0)
        // Reject unbounded future device clocks so timestamps always bound the audio.
        guard pageEnd.timeIntervalSince(receivedAt) <= maxFutureSkewSeconds else { return nil }

        let isFreshForPreRoll = receivedAt.timeIntervalSince(pageEnd) <= maxPreRollLagSeconds
        let pageStamp = pageIndex.map { PageStamp(pageIndex: $0, deviceTimeMillis: deviceTimeMillis) }
        if quiet?.isActiveDictation(receivedAt) == true {
            return .activeDictation(deviceTimeMillis: deviceTimeMillis, pageEndMs: pageEndMs)
        }
        let allTimed = timedPackets(
            packets: packets, deviceTimeMillis: deviceTimeMillis, receivedAt: receivedAt, pageStamp: pageStamp,
            boot: boot, uptimeMillis: uptimeMillis)
        let timed = nonQuiet(allTimed, guard: quiet)
        let kept = Set(timed.map(\.startMs))
        let quietDrop = allTimed.first { !kept.contains($0.startMs) }?.startMs
        return .packets(
            timed: timed, pageStamp: pageStamp, pageEndMs: pageEndMs, isFreshForPreRoll: isFreshForPreRoll,
            quietDrop: quietDrop)
    }

    static func retainedAudio(from packets: [TimedPacket], guard quiet: QuietGuard?) -> RetainedAudio? {
        let filtered = nonQuiet(packets, guard: quiet)
        guard !filtered.isEmpty, let bounds = bounds(of: filtered) else { return nil }
        return RetainedAudio(
            packets: filtered.map(\.data),
            from: bounds.from,
            to: bounds.to,
            audioStart: bounds.audioStart,
            audioEnd: bounds.audioEnd)
    }

    /// Decodes each contiguous retained chunk to 16 kHz mono PCM, using a fresh decoder per chunk so a gap never
    /// carries decoder state across missing packets.
    public static func decode(_ chunks: [RetainedChunk]) -> [(start: Date, pcm: [Int16])] {
        chunks.compactMap { chunk in
            guard !chunk.packets.isEmpty, let decoder = try? LiveOpusDecoder() else { return nil }
            let pcm = decoder.decodeInt16(chunk.packets)
            guard !pcm.isEmpty else { return nil }
            return (chunk.start, pcm)
        }
    }

    static func oggOf(_ packets: [Data]) -> Data? {
        do { return try DictationRecording.oggOpus(pendantPackets: packets) } catch { return nil }
    }

    static func nonQuiet(_ packets: [TimedPacket], guard quiet: QuietGuard?) -> [TimedPacket] {
        guard let quiet, let first = packets.first, let last = packets.last else { return packets }
        let span = CaptureInstant(millis: first.startMs)..<CaptureInstant(millis: last.endMs)
        let overlapping = quiet.quietRanges(span)
        guard !overlapping.isEmpty else { return packets }
        return packets.filter { packet in
            !overlapping.contains { quietRange in
                quietRange.lowerBound.millis < packet.endMs && quietRange.upperBound.millis > packet.startMs
            }
        }
    }

    /// Where filtering `packets` down to `kept` left a hole in what was captured: never what it took off the front.
    static func holes(in packets: [TimedPacket], keeping kept: [TimedPacket]) -> [Int64] {
        guard let first = kept.first else { return packets.prefix(1).map(\.startMs) }
        let starts = Set(kept.map(\.startMs))
        return packets.map(\.startMs).filter { $0 > first.startMs && !starts.contains($0) }
    }

    /// How much sound is missing between two packets; `nil` when the pendant restarted between them, so nothing tells.
    /// Pages whose indexes follow each other are timed by the pendant's uptime: a clock set between them moves their
    /// stamps, not their sound. With an index missing, stamps and uptime must both show none.
    static func lostMillis(between left: TimedPacket, and right: TimedPacket) -> Int64? {
        if let before = left.boot, let after = right.boot, before != after { return nil }
        let stamped = right.startMs - left.endMs
        guard let before = left.uptimeMs, let after = right.uptimeMs, let leftPage = left.pageStamp?.pageIndex,
            let rightPage = right.pageStamp?.pageIndex
        else { return stamped }
        let elapsed = Int64(clamping: (after &- before &- DeviceKind.packetMillis).magnitude)
        return rightPage == leftPage || rightPage == leftPage + 1 ? elapsed : max(stamped, elapsed)
    }

    /// Returns a skip reason if packets crossed a pendant restart or lost more than `maxLostMillis` above single-packet
    /// jitter; `nil` when intact.
    static func gapFailureReason(in packets: [TimedPacket]) -> String? {
        var lostMs: Int64 = 0
        for (left, right) in zip(packets, packets.dropFirst()) {
            guard let gap = lostMillis(between: left, and: right) else {
                return "pendant_restarted"
            }
            if gap > DeviceKind.packetMillis {
                lostMs += gap
                if lostMs > maxLostMillis {
                    return "packet_gap_\(lostMs)ms"
                }
            }
        }
        return nil
    }

    enum GapTrimResult: Sendable {
        case kept([TimedPacket])
        case failed(String)
    }

    /// Enforces `maxLostMillis` strictly across all speech packets (`endMs <= speechEndMs`), then keeps only the intact
    /// trailing-silence prefix past `speechEndMs` — trimming trailing silence at the first boundary/trailing gap or
    /// pendant restart instead of aborting the fast check.
    static func trimTrailingSilenceGaps(_ packets: [TimedPacket], speechEndMs: Int64) -> GapTrimResult {
        let speech = Array(packets.prefix { $0.endMs <= speechEndMs })
        let trailing = packets.dropFirst(speech.count)
        guard !speech.isEmpty else {
            if let reason = gapFailureReason(in: packets) { return .failed(reason) }
            return .kept(packets)
        }
        var lostMs: Int64 = 0
        for (left, right) in zip(speech, speech.dropFirst()) {
            guard let gap = lostMillis(between: left, and: right) else {
                return .failed("pendant_restarted")
            }
            if gap > DeviceKind.packetMillis {
                lostMs += gap
                if lostMs > maxLostMillis {
                    return .failed("packet_gap_\(lostMs)ms")
                }
            }
        }
        var kept = speech
        var prev = speech[speech.count - 1]
        for next in trailing {
            guard let gap = lostMillis(between: prev, and: next) else { break }
            if gap > DeviceKind.packetMillis {
                if lostMs + gap > maxLostMillis { break }
                lostMs += gap
            }
            kept.append(next)
            prev = next
        }
        return .kept(kept)
    }

    static func timedPackets(
        packets: [Data], deviceTimeMillis: Int64, receivedAt: Date, pageStamp: PageStamp?, boot: UInt64?,
        uptimeMillis: Int64?
    ) -> [TimedPacket] {
        var result: [TimedPacket] = []
        result.reserveCapacity(packets.count)
        for (index, data) in packets.enumerated() {
            let startMs = deviceTimeMillis + Int64(index) * DeviceKind.packetMillis
            let endMs = startMs + DeviceKind.packetMillis
            let remaining = Double(packets.count - index) * packetSeconds
            result.append(
                TimedPacket(
                    startMs: startMs,
                    endMs: endMs,
                    receiptFrom: receivedAt.addingTimeInterval(-remaining),
                    receivedAt: receivedAt,
                    pageStamp: pageStamp,
                    boot: boot,
                    uptimeMs: uptimeMillis.map { $0 &+ Int64(index) * DeviceKind.packetMillis },
                    data: data))
        }
        return result
    }

    static func merge(
        _ incoming: [TimedPacket],
        pageStamp: PageStamp?,
        into buffer: inout [TimedPacket],
        seenPages: inout Set<PageStamp>
    ) -> Int {
        guard !incoming.isEmpty else { return 0 }
        if let pageStamp, seenPages.contains(pageStamp) { return 0 }
        let added = insertNonOverlapping(incoming, into: &buffer)
        if let pageStamp { seenPages.insert(pageStamp) }
        return added
    }

    static func mergeSeed(
        _ incoming: [TimedPacket],
        into buffer: inout [TimedPacket],
        seenPages: inout Set<PageStamp>
    ) -> Int {
        guard !incoming.isEmpty else { return 0 }
        let added = insertNonOverlapping(incoming, into: &buffer)
        for packet in incoming {
            if let pageStamp = packet.pageStamp { seenPages.insert(pageStamp) }
        }
        return added
    }

    static func insertNonOverlapping(
        _ incoming: [TimedPacket], into buffer: inout [TimedPacket]
    ) -> Int {
        guard !incoming.isEmpty else { return 0 }
        if buffer.isEmpty || incoming[0].startMs >= buffer[buffer.count - 1].endMs {
            buffer.append(contentsOf: incoming)
            return incoming.count
        }
        var added = 0
        for packet in incoming {
            let idx = insertionIndex(for: packet.startMs, in: buffer)
            if idx > 0, buffer[idx - 1].endMs > packet.startMs { continue }
            if idx < buffer.count, buffer[idx].startMs < packet.endMs { continue }
            buffer.insert(packet, at: idx)
            added += 1
        }
        return added
    }

    private static func insertionIndex(for startMs: Int64, in buffer: [TimedPacket]) -> Int {
        var low = 0
        var high = buffer.count
        while low < high {
            let mid = low + (high - low) / 2
            if buffer[mid].startMs < startMs {
                low = mid + 1
            } else {
                high = mid
            }
        }
        return low
    }

    static func bounds(of packets: [TimedPacket]) -> Bounds? {
        guard let first = packets.first, let last = packets.last else { return nil }
        let audioStart = Date(timeIntervalSince1970: Double(first.startMs) / 1000.0)
        let audioEnd = Date(timeIntervalSince1970: Double(last.endMs) / 1000.0)
        var from = min(audioStart, first.receiptFrom)
        var latest = max(audioEnd, last.receivedAt)
        for packet in packets {
            let start = Date(timeIntervalSince1970: Double(packet.startMs) / 1000.0)
            let end = Date(timeIntervalSince1970: Double(packet.endMs) / 1000.0)
            from = min(from, min(start, packet.receiptFrom))
            latest = max(latest, max(end, packet.receivedAt))
        }
        return Bounds(from: from, to: latest, audioStart: audioStart, audioEnd: audioEnd)
    }

    static func contiguousChunks(from packets: [TimedPacket]) -> [RetainedChunk] {
        guard !packets.isEmpty else { return [] }
        var chunks: [RetainedChunk] = []
        var runStartMs = packets[0].startMs
        var runEndMs = packets[0].endMs
        var runData: [Data] = [packets[0].data]
        for packet in packets.dropFirst() {
            if packet.startMs == runEndMs {
                runData.append(packet.data)
                runEndMs = packet.endMs
            } else {
                chunks.append(
                    RetainedChunk(
                        start: Date(timeIntervalSince1970: Double(runStartMs) / 1000.0),
                        packets: runData))
                runStartMs = packet.startMs
                runEndMs = packet.endMs
                runData = [packet.data]
            }
        }
        chunks.append(
            RetainedChunk(
                start: Date(timeIntervalSince1970: Double(runStartMs) / 1000.0),
                packets: runData))
        return chunks
    }
}
