import Foundation

/// Device policy comes from the protocol and firmware provenance, independently of its codec implementation.
public struct DeviceTraits: Sendable {
    public let deviceID: String
    public let advertisedService: String
    public let clockStepMillis: Int64?
    /// How new audio reaches the phone. Pulling more often costs recording time on legacy batch devices.
    public enum Listening: Sendable, Equatable {
        case push
        case batches(rest: TimeInterval, lowPowerRest: TimeInterval)
    }
    public let listening: Listening
    public let anchorsClock: Bool
    public let carriesDrainIntoNewLife: Bool
    public let restartsNumbersWhenCleared: Bool
    /// Nothing is sent until the firmware revision was read and spoken by this build (`OmiFirmware.oldestSpoken`).
    public let hasFirmwareGate: Bool
    /// It can take up to the full reply window to answer the first request, so silence until then means nothing.
    public let isSlowToAnswer: Bool
    /// Its recordings can cover the same time twice (the ring and a live copy), each its own band of pages.
    public let hasOverlappingRecordings: Bool
    /// It sends pages by itself while a phone holds its link.
    public var pushesPages: Bool { listening == .push }

    /// Per-pendant source id scoped to the paired Bluetooth peripheral so two iPhones (or a replacement pendant)
    /// never collide on one source. Falls back to the legacy fixed `deviceID` when no peripheral is known.
    public func deviceID(for peripheral: UUID?) -> String {
        guard let peripheral else { return deviceID }
        return "\(deviceID)-\(peripheral.uuidString.lowercased())"
    }

    /// Existing capture defaults, kept byte-for-byte in behavior; protocol observations are recorded in docs/pendant.md.
    public static let ackBatchSize = 25
    public static let replyTimeout: Duration = .seconds(10)
    public static let handshakeTimeout: Duration = .seconds(4)
    public static let confirmationPollInterval: Duration = .seconds(1)
    public static let pageIdleTimeout: Duration = .seconds(5)
    public static let resyncInterval: Duration = .seconds(300)
    public static let stallTimeout: Duration = .seconds(360)

    public static let all: [DeviceKind: DeviceTraits] = [
        // docs/research/pendant-vad.md; docs/pendant.md
        .limitless: .init(
            deviceID: "limitless-pendant", advertisedService: PendantGATT.service, clockStepMillis: nil,
            listening: .push, anchorsClock: true, carriesDrainIntoNewLife: false, restartsNumbersWhenCleared: false,
            hasFirmwareGate: false, isSlowToAnswer: false, hasOverlappingRecordings: false),
        // docs/research/omi.md; transport.c 3.0.21 and 3.0.24
        .omi: .init(
            deviceID: "omi-pendant", advertisedService: OmiGATT.audioService, clockStepMillis: 1000,
            listening: .batches(rest: 30, lowPowerRest: 90), anchorsClock: false, carriesDrainIntoNewLife: true,
            restartsNumbersWhenCleared: true, hasFirmwareGate: true, isSlowToAnswer: true,
            hasOverlappingRecordings: true),
    ]
}

extension DeviceKind {
    public var traits: DeviceTraits {
        guard let traits = DeviceTraits.all[self] else { preconditionFailure("Missing Pendant traits") }
        return traits
    }
}
