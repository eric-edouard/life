import Foundation
import PendantProtocol

public enum AckPolicy: Sendable, Equatable {
    /// Drain, persist and record gaps, but never send `DeleteFlashPage`. Re-delivered pages simply dedupe.
    case observe
    /// ACK the contiguous durable prefix the sink authorizes, capped by what this drain itself saw.
    case acknowledge
}

public struct CaptureConfiguration: Sendable {
    public var ackPolicy: AckPolicy
    /// Pages settled between ACKs. Omi uses 25.
    public var ackBatchSize: Int
    public var replyTimeout: Duration
    /// A new connection that answers nothing for this long is held by another app, which makes the Pendant drop our
    /// writes silently. ponytail: a healthy Pendant answers the clock set well within it; tune on hardware.
    public var handshakeTimeout: Duration
    /// How often a pause or resume is re-checked until the Pendant reports it or `replyTimeout` passes.
    public var confirmationPollInterval: Duration
    /// A download with no page for this long is over (pendant-cli uses 5 s).
    public var pageIdleTimeout: Duration
    /// Foreground only (`resyncWhileActive`): a fallback cycle in case a Pendant event was missed. Background sync is
    /// event-driven, since iOS suspends timers there. ponytail: fixed; tune from battery runs on hardware.
    public var resyncInterval: Duration
    /// A connection that handles no Pendant message for this long has stalled (`watchStall`); the same silence makes
    /// its telemetry stale (`EvidenceFreshness.freshFor`). The Pendant speaks at least every ~2.2 min, battery pushes
    /// included, paused or not (owner's unit, 20 Oct).
    public static let stallTimeout: Duration = DeviceTraits.stallTimeout
    public var stallTimeout: Duration

    public init(
        ackPolicy: AckPolicy = .observe, ackBatchSize: Int = DeviceTraits.ackBatchSize,
        replyTimeout: Duration = DeviceTraits.replyTimeout,
        handshakeTimeout: Duration = DeviceTraits.handshakeTimeout,
        confirmationPollInterval: Duration = DeviceTraits.confirmationPollInterval,
        pageIdleTimeout: Duration = DeviceTraits.pageIdleTimeout,
        resyncInterval: Duration = DeviceTraits.resyncInterval,
        stallTimeout: Duration = Self.stallTimeout
    ) {
        self.ackPolicy = ackPolicy
        self.ackBatchSize = ackBatchSize
        self.replyTimeout = replyTimeout
        self.handshakeTimeout = handshakeTimeout
        self.confirmationPollInterval = confirmationPollInterval
        self.pageIdleTimeout = pageIdleTimeout
        self.resyncInterval = resyncInterval
        self.stallTimeout = stallTimeout
    }
}
