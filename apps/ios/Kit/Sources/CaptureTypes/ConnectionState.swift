import Foundation

/// A pendant one scan heard, with its signal strength then (`rssi`, dBm; nil when the radio gave none).
public struct DiscoveredPendant: Sendable, Hashable {
    public var id: UUID
    public var name: String?
    public var rssi: Int?

    public init(id: UUID, name: String?, rssi: Int? = nil) {
        self.id = id
        self.name = name
        self.rssi = rssi
    }
}

public enum ConnectionState: Sendable, Equatable {
    /// Not started, or Bluetooth state not yet known.
    case idle
    case bluetoothOff
    case unauthorized
    case unsupported
    case scanning
    /// An explicit discovery attempt exhausted its scan budget; only Discover retries it.
    case scanTimedOut
    /// Pairing a new pendant, the scan heard several, or any other than the one remembered (someone else's
    /// nearby): nothing connects until the owner picks his, since draining a neighbour's Omi deletes its audio. Closest first.
    case choosing([DiscoveredPendant])
    /// Pending connect to a known Pendant. Never times out.
    case connecting(UUID)
    /// Link up, services not ready yet.
    case discovering(UUID)
    /// The link needs bonding: the system pairing sheet, or a bond held by another phone.
    case pairingPending(UUID)
    case ready(UUID)
    /// Connected but the Pendant ignores us, most likely because another app holds it, or an Omi whose firmware Life
    /// must not drain (`OmiFirmware.isTooOld`). We let go of the link, never reconnect, and wait for the owner to retry.
    case busyElsewhere(UUID)
    /// Link lost; a pending reconnect is open.
    case disconnected(UUID, DisconnectReason)
    /// Let go between drains, with no pending connect: an Omi before 3.0.24 drops its audio while a phone is connected
    /// (`DeviceTraits.pushesPages`). The next sync connects again.
    case resting(UUID)
}

extension ConnectionState {
    /// The pendant this state is about, when it names one.
    public var peripheral: UUID? {
        switch self {
        case .connecting(let id), .discovering(let id), .pairingPending(let id), .ready(let id), .busyElsewhere(let id),
            .disconnected(let id, _), .resting(let id):
            id
        case .idle, .bluetoothOff, .unauthorized, .unsupported, .scanning, .scanTimedOut, .choosing: nil
        }
    }

    /// Its case on the wire (the heartbeat's openapi enum, developer reporting's `state`), without payloads: those carry
    /// Bluetooth identifiers. Choosing is still looking to the server; onboarding's reporting names it
    /// `several_nearby`.
    public var caseName: String {
        switch self {
        case .idle: "idle"
        case .bluetoothOff: "bluetooth_off"
        case .unauthorized: "unauthorized"
        case .unsupported: "unsupported"
        case .scanning, .choosing: "scanning"
        case .scanTimedOut: "scan_timed_out"
        case .connecting: "connecting"
        case .discovering: "discovering"
        case .pairingPending: "pairing_pending"
        case .ready: "ready"
        case .busyElsewhere: "busy_elsewhere"
        // The server's names: an Omi between drains is a link the app let go of.
        case .disconnected, .resting: "disconnected"
        }
    }
}
