import Foundation
import PendantProtocol

public enum ConnectionState: Sendable, Equatable {
    /// Not started, or Bluetooth state not yet known.
    case idle
    case bluetoothOff
    case unauthorized
    case unsupported
    case scanning
    /// An explicit discovery attempt exhausted its scan budget; only Discover retries it.
    case scanTimedOut
    /// Pending connect to a known Pendant. Never times out.
    case connecting(UUID)
    /// Link up, services not ready yet.
    case discovering(UUID)
    /// The link needs bonding: the system pairing sheet, or a bond held by another phone.
    case pairingPending(UUID)
    case ready(UUID)
    /// Connected but the Pendant ignores us, most likely because another app holds it. We let go of the link
    /// so we don't starve that app, and wait for the owner to retry.
    case busyElsewhere(UUID)
    /// Link lost; a pending reconnect is open.
    case disconnected(UUID, DisconnectReason)
    /// Let go between drains, with no pending connect: an Omi before 3.0.24 drops its audio while a phone is connected
    /// (`DeviceKind.holdsLink`). The next sync connects again.
    case resting(UUID)
}
