import CaptureTypes
import Foundation
import PendantProtocol

/// The phone's Bluetooth radio as the transport sees it.
public enum BluetoothAvailability: Sendable, Equatable {
    case unknown
    case poweredOn
    case poweredOff
    case unauthorized
    case unsupported
}

/// Everything a transport reports, in order, on one stream.
public enum TransportEvent: Sendable, Equatable {
    case availability(BluetoothAvailability)
    /// Every pendant one scan heard in its listening window, closest first.
    case discovered([DiscoveredPendant])
    /// State restoration handed back this peripheral; a connect to it is (or was) pending.
    case restored(UUID)
    /// Link up; services are being discovered.
    case linkUp(UUID)
    /// Data characteristic is notifying and the control characteristic is known: commands may flow. The services found
    /// say which pendant it is.
    case ready(UUID, DeviceKind)
    /// The link needs encryption: the system pairing sheet is up, or the Pendant is bonded elsewhere.
    case pairingRequired(UUID)
    /// One raw fragment from the data characteristic.
    case notification(Data)
    /// Standard battery level characteristic, 0–100.
    case batteryLevel(Int)
    /// Omi charging status (`OmiGATT.chargingStatus`, 19B10013): `true` while charging, `false` when not, `nil` when
    /// a read failed or carried an unknown byte (clears any earlier reading on this link).
    case chargingStatus(Bool?)
    /// Device Information's firmware revision (0x2A26), read once per link. Only the Omi's is read.
    case firmwareRevision(String)
    /// Device Information's model number (0x2A24), read with the firmware revision: which Omi hardware it is
    /// (`OmiFirmwareUpdate`).
    case modelNumber(String)
    /// Live Opus audio packet from `OmiGATT.audioData` (`19B10001`), only when custody live streaming is active.
    case omiLiveAudio(Data)
    /// Live button notification from `OmiGATT.buttonData` (`23BA7925`).
    case omiButton(Data)
    /// Confirmation of `OmiGATT.audioData` (`19B10001`) notification state after `setOmiLiveStreaming(_:)`.
    case omiLiveStreamingChanged(Bool)
    case disconnected(UUID, DisconnectReason)
}

/// Where a write goes: the command characteristic, or the Omi's clock (`OmiGATT.timeWrite`).
public enum WriteTarget: Sendable, Equatable {
    case control
    case clock
    /// An Omi's dim ratio (`OmiGATT.dimRatio`); the Limitless Pendant sets its light on `control`.
    case light
}

public enum TransportError: Error, Sendable, Equatable {
    case notReady
    case insufficientAuthentication
    case writeFailed(String)
}

/// The seam between capture logic and the radio. `CoreBluetoothTransport` in the app,
/// `FakePendantTransport` in Debug builds and tests.
public protocol PendantTransport: Sendable {
    /// Single consumer. Finishes only when the transport is torn down.
    var events: AsyncStream<TransportEvent> { get }
    /// Starts reporting availability (and restoration). The real radio did at init; what it reported waits in `events`.
    func start() async
    /// Scans for `kind` alone, or for any pendant when nil.
    func scan(for kind: DeviceKind?) async
    func stopScan() async
    /// A pending connect that never times out: it completes whenever the Pendant comes into range.
    func connect(_ id: UUID) async
    func disconnect() async
    /// Writes with response. Writes are serialized; success proves delivery, not execution.
    func write(_ bytes: Data, to target: WriteTarget) async throws(TransportError)
    /// Re-reads the standard battery level (0x2A19) and, on an Omi, its charging status (19B10013); answers arrive as
    /// `.batteryLevel` and `.chargingStatus`. They notify only on a change, so steady values (a paused Pendant) would
    /// otherwise never be reported again. No-op when not ready.
    func readBattery() async
    /// Subscribes or unsubscribes Omi live audio (`19B10001`) and button (`23BA7925`). Must be enabled ONLY after
    /// `CUSTODY_ENABLE` ACK grants `OMI_CAP_LIVE_PERSIST`. Confirmed via `.omiLiveStreamingChanged`.
    func setOmiLiveStreaming(_ enabled: Bool) async
}

extension PendantTransport {
    public func setOmiLiveStreaming(_ enabled: Bool) async { /* no-op for non-Omi transports */  }
}
