import Foundation
import PendantProtocol
import Timeline

/// Pure wake-candidate gating for on-phone "Hey Life" detection: computes page and wake intervals, enforces the
/// detector's refractory window, and suppresses candidates overlapping quiet ranges or active phone dictation
/// without consuming the refractory interval.
public struct HeyLifeWakeGate: Sendable {
    public static let refractoryMillis: Int64 = 2_000
    public static let wakeSpanMillis: Int64 = 1_500

    public struct PageSpan: Equatable, Sendable {
        public let interval: Range<CaptureInstant>
        public let hasValidDeviceClock: Bool
        public let pageEndMillis: Int64
    }

    public struct Candidate: Equatable, Sendable {
        public let start: Date
        public let end: Date
        public let range: Range<CaptureInstant>
        public let refractoryKey: Int64
    }

    public private(set) var lastCandidateMillis: Int64?

    public init(lastCandidateMillis: Int64? = nil) {
        self.lastCandidateMillis = lastCandidateMillis
    }

    public mutating func reset() {
        lastCandidateMillis = nil
    }

    /// Computes the capture interval of one live page on the device clock when valid, falling back to `receivedAt`.
    public static func pageSpan(
        deviceTimeMillis: Int64, packetCount: Int, receivedAt: Date
    ) -> PageSpan {
        let (durationMs, mulOverflow) = Int64(packetCount).multipliedReportingOverflow(by: DeviceKind.packetMillis)
        let (pageEndMs, addOverflow) = deviceTimeMillis.addingReportingOverflow(durationMs)
        let hasValidDeviceClock =
            deviceTimeMillis > ClockModel.earliestPlausibleMillis && !mulOverflow && !addOverflow
        if hasValidDeviceClock {
            let start = CaptureInstant(millis: deviceTimeMillis)
            let end = CaptureInstant(millis: max(pageEndMs, deviceTimeMillis))
            return PageSpan(interval: start..<end, hasValidDeviceClock: true, pageEndMillis: pageEndMs)
        }
        let end = CaptureInstant(receivedAt)
        let safeDuration = mulOverflow ? 0 : max(0, durationMs)
        let start = end.advanced(by: -safeDuration)
        return PageSpan(interval: start..<end, hasValidDeviceClock: false, pageEndMillis: end.millis)
    }

    /// Synchronous first pass: checks `score >= threshold` and the detector refractory window without consuming it.
    public func candidate(
        score: Float,
        threshold: Float,
        deviceTimeMillis: Int64,
        packetCount: Int,
        receivedAt: Date
    ) -> Candidate? {
        guard score >= threshold else { return nil }
        let span = Self.pageSpan(deviceTimeMillis: deviceTimeMillis, packetCount: packetCount, receivedAt: receivedAt)
        let refractoryKey = span.hasValidDeviceClock ? deviceTimeMillis : span.pageEndMillis
        let refractoryClear = lastCandidateMillis.map { refractoryKey - $0 >= Self.refractoryMillis } ?? true
        guard refractoryClear else { return nil }
        let endDate =
            span.hasValidDeviceClock
            ? Date(timeIntervalSince1970: Double(span.pageEndMillis) / 1000.0)
            : receivedAt
        let startDate = endDate.addingTimeInterval(-Double(Self.wakeSpanMillis) / 1000.0)
        return Candidate(
            start: startDate, end: endDate, range: CaptureInstant(startDate)..<CaptureInstant(endDate),
            refractoryKey: refractoryKey)
    }

    /// Commits a non-suppressed candidate, advancing the detector's refractory window.
    public mutating func accept(_ candidate: Candidate) {
        lastCandidateMillis = candidate.refractoryKey
    }
}
