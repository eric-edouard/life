import CaptureTypes
import Foundation

public enum ConnectionEvent: Sendable, Equatable {
    case start(knownDevice: UUID?)
    /// The owner asked to find a Pendant (setup or retry). Only this may start a scan: launching never does,
    /// so a new install can never take the Pendant from another app on its own.
    case discover
    /// The owner asked to pair one with this phone. It scans even with one remembered, whose id may be another
    /// iPhone's (a restored backup): a Bluetooth id means nothing on another phone, so waiting on it alone never ends.
    /// The remembered one's pending connect stays open beside the scan.
    case pair
    /// Only an unfinished handshake on the device the owner just retried.
    case retryPairing(UUID)
    /// Pairing was left unfinished. `returningTo`: the pendant this phone still remembers, waited for again.
    case cancelPairing(returningTo: UUID? = nil)
    case scanTimedOut
    /// The owner replaces the Pendant: this phone lets go of the remembered one and looks for another, never taking
    /// that one again. It clears only the phone's own memory of the Pendant, never the Pendant's pairing or its audio.
    case forget
    case availability(BluetoothAvailability)
    /// What one scan heard, closest first.
    case discovered([DiscoveredPendant])
    /// The owner picked his pendant among several heard (`ConnectionState.choosing`).
    case choose(UUID)
    case restored(UUID)
    case linkUp(UUID)
    case ready(UUID)
    case pairingRequired(UUID)
    /// The handshake status query got no reply at all.
    case unresponsive(UUID)
    /// An Omi whose firmware Life must not drain (`OmiFirmware.isTooOld`): let go until the owner retries.
    case firmwareTooOld(UUID)
    /// The app stopped handling the Pendant's messages on a live link (`DrainCoordinator.watchStall`).
    case stalled(UUID)
    /// A drain settled on a pendant that must not stay connected, or a firmware update needs its link: let go of it,
    /// a pending connect included, with none pending after.
    case release(UUID)
    case disconnected(UUID, DisconnectReason)
}

public enum ConnectionEffect: Sendable, Equatable {
    case scan
    case stopScan
    case connect(UUID)
    case disconnect
    /// A new connection is ready. Its generation fences every task that belongs to it.
    case sessionStarted(UUID, generation: UInt64)
    case sessionEnded(generation: UInt64)
}

/// Pure connection state machine: `handle(event)` returns the effects to perform, in order.
public struct ConnectionMachine: Sendable {
    public private(set) var state: ConnectionState = .idle
    public private(set) var device: UUID?
    public private(set) var generation: UInt64 = 0
    /// The pendant this phone really heard or linked with, until its session ends: a pending connect alone proves
    /// nothing is there.
    public private(set) var found: UUID?
    private var started = false
    private var discoveryAllowed = false
    /// Pairing, with the remembered pendant not found yet: a scan runs beside its pending connect.
    private var scansBesideKnown = false
    /// The Pendant the owner let go of: a scan skips it, so replacing finds the new one.
    private var forgotten: UUID?
    private var availability: BluetoothAvailability = .unknown

    public init() { /* defaults */  }

    public mutating func handle(_ event: ConnectionEvent) -> [ConnectionEffect] {
        switch event {
        case .start(let known):
            started = true
            scansBesideKnown = false
            device = known ?? device
            if known != nil { forgotten = nil }
            return resume()
        case .scanTimedOut:
            guard state == .scanning else { return [] }
            discoveryAllowed = false
            scansBesideKnown = false
            state = .scanTimedOut
            return [.stopScan]
        case .discover, .pair:
            started = true
            discoveryAllowed = true
            if event == .pair { scansBesideKnown = needsScanToPair }
            // After a missed scan, an explicit Scan again allows re-pairing the previously forgotten pendant.
            if state == .scanTimedOut { forgotten = nil }
            return resume()
        case .cancelPairing(let known):
            scansBesideKnown = false
            if let known {
                // Paired meanwhile, or never looked past the remembered one: nothing to undo.
                if case .ready = state { return [] }
                if device == known, ![.scanning, .scanTimedOut].contains(state), !isChoosing { return [] }
            }
            let ended = endSession()
            let stop: [ConnectionEffect] = state == .scanning ? [.stopScan] : device == nil ? [] : [.disconnect]
            device = known
            found = nil
            started = known != nil
            discoveryAllowed = false
            if availability == .poweredOn { state = .idle }
            return ended + stop + resume()
        case .forget:
            started = true
            discoveryAllowed = true
            let ended = endSession()
            forgotten = device
            device = nil
            found = nil
            scansBesideKnown = false
            if availability == .poweredOn { state = .idle }
            // The disconnect cancels a live link or a pending connect to the old Pendant, and it is not one for the next.
            return ended + (forgotten == nil ? [] : [.disconnect]) + resume()
        case .availability(let new):
            guard new != availability else { return [] }
            availability = new
            let ended = endSession()
            switch new {
            case .poweredOn:
                if !started { state = .idle }
                return ended + resume()
            case .poweredOff: state = .bluetoothOff
            case .unauthorized: state = .unauthorized
            case .unsupported: state = .unsupported
            case .unknown: state = .idle
            }
            found = nil
            return ended
        case .discovered(let heard):
            // With none remembered, one heard is his and several wait for his pick. With one remembered, any other
            // waits for it too, even alone: his may only be flat. Connecting to a neighbour's would drain it, and a
            // drain deletes what it read.
            guard state == .scanning else { return [] }
            let candidates = heard.filter { $0.id != forgotten }
            guard let first = candidates.first else { return [] }
            // The remembered one, heard under this phone's own id, is his whoever else is near.
            let known = candidates.first { $0.id == device }
            guard let only = known ?? (device == nil && candidates.count == 1 ? first : nil) else {
                state = .choosing(candidates)
                return [.stopScan]
            }
            return [.stopScan] + take(only.id)
        case .choose(let id):
            guard case .choosing(let candidates) = state, candidates.contains(where: { $0.id == id }) else { return [] }
            return take(id)
        case .restored(let id):
            device = id
            if state == .idle { state = .connecting(id) }
            return []
        case .linkUp(let id):
            // Once ready, the link is up: a second one must not leave its session running under "not ready" (25 Oct).
            guard id == device, state != .ready(id) else { return [] }
            // The remembered one came back while pairing scanned for any.
            let stop: [ConnectionEffect] = state == .scanning ? [.stopScan] : []
            found = id
            scansBesideKnown = false
            state = .discovering(id)
            return stop
        case .ready(let id):
            guard id == device else { return [] }
            generation += 1
            state = .ready(id)
            return [.sessionStarted(id, generation: generation)]
        case .pairingRequired(let id):
            guard id == device else { return [] }
            let ended = endSession()
            found = id
            state = .pairingPending(id)
            return ended
        case .unresponsive(let id), .firmwareTooOld(let id):
            guard id == device else { return [] }
            let ended = endSession()
            state = .busyElsewhere(id)
            return ended + [.disconnect]
        case .retryPairing(let id):
            guard availability == .poweredOn, id == device else { return [] }
            switch state {
            case .discovering(id), .pairingPending(id):
                state = .connecting(id)
                return [.disconnect]  // The disconnect reconnects to this same device.
            case .busyElsewhere(id), .disconnected(id, _): return resume()
            default: return []  // In particular, leave a pending connect or a completed pairing alone.
            }
        case .stalled(let id):
            guard id == device, case .ready = state else { return [] }
            let ended = endSession()
            state = .connecting(id)
            // The disconnect it causes reconnects (`.disconnected`).
            return ended + [.disconnect]
        case .release(let id):
            // A drain releases a ready link; a firmware update a pending connect or one coming up too.
            switch state {
            case .ready(id), .connecting(id), .discovering(id), .disconnected(id, _): break
            default: return []
            }
            guard id == device else { return [] }
            let ended = endSession()
            state = .resting(id)
            return ended + [.disconnect]
        case .disconnected(let id, let reason):
            guard id == device else { return [] }
            let ended = endSession()
            switch state {
            case .busyElsewhere, .resting, .scanning, .scanTimedOut, .choosing: return ended
            default: break
            }
            guard availability == .poweredOn else { return ended }
            state = .disconnected(id, reason)
            return ended + [.connect(id)]
        }
    }

    private mutating func resume() -> [ConnectionEffect] {
        guard started, availability == .poweredOn else { return [] }
        if case .ready = state { return [] }
        if let device {
            // Keep an active link-up or iOS pairing prompt intact when the pairing sheet opens after `forget()`.
            switch state {
            case .discovering(device), .pairingPending(device):
                return []
            default: break
            }
            if scansBesideKnown {
                state = .scanning
                return [.scan, .connect(device)]
            }
            // A known Pendant is a pending connect, never a scan: it completes whenever it comes back in range.
            let stop: [ConnectionEffect] = state == .scanning ? [.stopScan] : []
            state = .connecting(device)
            return stop + [.connect(device)]
        }
        guard discoveryAllowed else {
            state = .idle
            return []
        }
        state = .scanning
        return [.scan]
    }

    /// Whether pairing must scan although one is remembered: not for one on a live link, found by this attempt, or let
    /// go between drains.
    private var needsScanToPair: Bool {
        switch state {
        case .ready, .discovering, .pairingPending, .resting: false
        default: device != nil && device != found
        }
    }

    private var isChoosing: Bool { if case .choosing = state { true } else { false } }

    /// Connects to one just heard, letting go of a pending connect to another.
    private mutating func take(_ id: UUID) -> [ConnectionEffect] {
        let letGo: [ConnectionEffect] = device == nil || device == id ? [] : [.disconnect]
        device = id
        found = id
        scansBesideKnown = false
        state = .connecting(id)
        return letGo + [.connect(id)]
    }

    private mutating func endSession() -> [ConnectionEffect] {
        guard case .ready = state else { return [] }
        found = nil
        return [.sessionEnded(generation: generation)]
    }
}
