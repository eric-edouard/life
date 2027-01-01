import BackgroundWork
import CaptureTypes
import Foundation
import PendantProtocol
import SourceStore
import Synchronization
import Timeline

/// One durably stored Limitless Pendant page handed to bounded, non-blocking observers after `PageSink.persist`.
public struct StoredAudioPage: Sendable {
    public var pageIndex: UInt64
    /// When its first packet plays on the device's clock.
    public var deviceTimeMillis: Int64
    public var packets: [Data]
    public var receivedAt: Date
    /// Which boot of the Pendant wrote it, and that boot's uptime when its first packet plays; `nil` for an Omi. Setting
    /// the clock between two pages moves their stamps apart, never their uptimes (`ClockModel`).
    public var boot: UInt64?
    public var uptimeMillis: Int64?
    public var didStopSession: Bool = false

    public init(
        pageIndex: UInt64, deviceTimeMillis: Int64, packets: [Data], receivedAt: Date, didStopSession: Bool = false
    ) {
        self.pageIndex = pageIndex
        self.deviceTimeMillis = deviceTimeMillis
        self.packets = packets
        self.receivedAt = receivedAt
        self.didStopSession = didStopSession
    }

    /// A Pendant's page stamped `openedMillis` when it opened. Its audio starts at its first packet's offset, as in
    /// `CaptureTimeline`: a recording's first page often opens a second before it.
    init(pageIndex: UInt64, openedMillis: Int64, content: DecodedPage, receivedAt: Date) {
        let offset = content.packets.first?.offsetMillis ?? 0
        self.init(
            pageIndex: pageIndex, deviceTimeMillis: openedMillis &+ offset, packets: content.packets.map(\.data),
            receivedAt: receivedAt, didStopSession: content.didStopSession)
        boot = content.boot
        uptimeMillis = content.uptimeMillis.map { Int64(clamping: $0) &+ offset }
    }
}

/// Owns one Pendant: connection, drain and recording control, and publishes `CaptureStatus`.
///
/// Every connection gets a generation number and every drain an id. Anything that awaits (the sink, a write,
/// a timer) re-checks both afterwards, so work from an old connection can never ACK on a newer one.
///
/// Background: download mode stays on after the first drain of a connection, so pages the Pendant seals may arrive
/// by themselves, each notification waking the app (UNVERIFIED on hardware that the firmware keeps pushing them).
/// Every Pendant event (a status push, a recording change, a live storage-session marker, a reconnect) also checks
/// for pages the stream did not bring (`catchUp`). No timer drives background work.
public actor DrainCoordinator: OmiUpdateDrain {
    /// Pendant `soc` from status when 0x2A19 did not answer: treated as percent; outside this range is ignored (UNVERIFIED).
    private static let batteryStateOfChargeRange: ClosedRange<Int64> = 0...100

    enum StatusPurpose {
        case drain
        case confirmRecording
        case refresh
        case resumeDownload
        case pressCheck
    }

    enum PressCheck {
        case sending
        case resolved(UInt64?)
        case suspended(requestID: Int64, continuation: CheckedContinuation<UInt64?, Never>)
    }

    struct Session {
        let generation: UInt64
        let peripheral: UUID
        let kind: DeviceKind
        var codec: any DeviceCodec
        var queries: [(id: Int64, purpose: StatusPurpose)] = []
        var controlRequest: Int64?
        var hasReplied = false
        /// Download mode left on after a drain, so new pages arrive as they seal. Turning it off and on again would
        /// restart the stream from the oldest unacked page: in observe mode, everything again.
        var tailing = false
        /// The highest page this connection's stream delivered. A trigger only fetches what lies past it.
        var streamedThrough: UInt64?
        /// A trigger came while a drain or its status query was under way: look again once that is done.
        var catchUpPending = false
        /// Pushed pages settled since the last ACK, carried from one pushed drain to the next so ACKs stay batched.
        var unackedTail = 0
        /// The last `SetCurrentTime` (phone time, and the RTC just before it when a press measured it), until the
        /// drain status after it says where its pages begin.
        var clockSet: (phoneMillis: Int64, deviceMillisBeforeSet: Int64?)?
        /// Short presses since boot in the last button status: a press is fresh only when this rises.
        var shortPresses: UInt64?
        /// RTC minus phone time from a trusted press since the last set (`PressClock`).
        var clockOffsetMillis: Int64?
        /// Pages a drain on this connection settled itself. The flash can't restart its indices while we hold the
        /// bond, so only this, never the store's receipts, lets observe mode skip a download.
        var verified: ClosedRange<UInt64>?
        /// The flash life this connection stores into, chosen from `DeviceInfo` before the first drain.
        var life: FlashLife?
        var awaitingInfo = false
        /// Nothing is sent to an Omi (no clock, no INFO, no read, no ack) until its firmware passed the gate
        /// (`checkFirmware`); a Limitless Pendant has no gate.
        var isFirmwareChecked: Bool
        var drain: Drain?
        /// ACKs the device answers before they free (`DeviceCodec.awaitsAcknowledgeReply`), by request id: the index
        /// each frees through. The link stays up until each is answered or times out.
        var acksInFlight: [Int64: UInt64] = [:]
        /// A let-go waiting for `acksInFlight` to empty.
        var isLetGoWaiting = false
        /// The firmware gate's let-go waits for the battery read (`letGoTooOld`).
        var isLetGoAwaitingBattery = false
        /// All an Omi link holds beside the drain (`DrainCoordinator+OmiLive`); untouched on a Limitless Pendant.
        var omi = OmiLive()
        /// One in-flight numbered status query asked at a short press to prove silence.
        var pressCheck: PressCheck?
    }

    let transport: any PendantTransport
    let sink: any PageSink
    let event: @Sendable (String, [String: String]) -> Void
    let onLiveAudioPage: (@Sendable (StoredAudioPage) -> Void)?
    let onRecordingModeChange: (@Sendable (Observed<Bool>?) -> Void)?
    private var lastPersistedRecordingMode: Observed<Bool>?
    private var scanMeter: BackgroundBudgetMeter?
    private var isWatchingLive = false
    private var restingSince: Date?
    private let isLowPowerModeEnabled: @Sendable () -> Bool
    private var scanTask: Task<Void, Never>?
    private var scanAttempt: UInt64 = 0
    public static let scanBudget: Duration = .seconds(BackgroundBudget.of(.discovery).wallSeconds)
    private var scanKind: DeviceKind?
    private let deviceIDResolver: @Sendable (DeviceKind, UUID?) -> String
    func deviceIDs(_ kind: DeviceKind) -> String { deviceIDResolver(kind, session?.peripheral) }
    /// The connected pendant's slot in the store. Settling a page uses its drain's kind instead.
    var deviceID: String { deviceIDs(session?.kind ?? status.deviceKind ?? .limitless) }
    let configuration: CaptureConfiguration
    let now: @Sendable () -> Date
    /// Every timer's clock, so tests can move time on instead of waiting for it.
    let clock: any Clock<Duration>
    private let statusContinuation: AsyncStream<CaptureStatus>.Continuation
    let shortPressContinuation: AsyncStream<PressEvent>.Continuation
    var connection = ConnectionMachine()
    private var recording = RecordingControl()
    private var pressGate: PressGate = .init()
    var session: Session?
    var drainCounter: UInt64 = 0
    var measuredAudio: (seconds: Double, pages: Int) = (0, 0)
    private var sound = SoundEvidence()
    var persistTasks: [Task<Void, Never>] = []
    /// Stamped from this actor every `beatInterval` while `run` runs (`stampBeat`); `FreezeWatch` reads it off the
    /// actor (`lastBeat`) to notice when no task runs here at all.
    nonisolated private let beat = Mutex(Date.distantPast)
    static let beatInterval: Duration = .seconds(30)
    /// Low Power Mode poll interval (seconds); not tied to `beatInterval` in code.
    private static let lowPowerLiveRefreshSeconds: Int64 = 30
    /// Low Power Mode: live status polls every 30 s, not `liveRefresh` (saves radio time).
    static let lowPowerLiveRefresh: Duration = .seconds(lowPowerLiveRefreshSeconds)
    nonisolated public var lastBeat: Date { beat.withLock { $0 } }
    private func stampBeat() { beat.withLock { $0 = now() } }
    /// The transport event the run loop is handling (`nil` between events) and the writes not yet answered by the
    /// transport: what a stall was parked in.
    private var handling: TransportEvent?
    /// The firmware revision read on this link (`checkFirmware`), reset at each link up so an update between
    /// connections counts. `status.firmwareRevision` keeps the last one read, so the screen doesn't flicker.
    var linkRevision: String?
    /// Whether the standard battery level (0x2A19) answered on this link, so it wins over status messages.
    private var linkHasBatteryLevel = false
    var writesInFlight = 0
    /// An Omi firmware update holds the pendant (`OmiFirmwareUpdate`): nothing is written to it (no clock, read, drain
    /// or ack) and a silent link isn't taken for one held elsewhere. Its link may come and go meanwhile.
    public private(set) var isHeldForFirmwareUpdate = false
    /// During the upload itself Life stays off the link (`releaseLinkForFirmwareUpdate`): it neither connects nor
    /// keeps a link that comes up, so the uploader's is the only one and the next link Life opens follows the restart.
    public private(set) var isOffLinkForFirmwareUpdate = false
    /// How long the firmware gate waits for a battery read before it lets go of an Omi: the update's card needs it.
    static let batteryWaitBeforeLetGo: Duration = .seconds(3)

    /// Latest snapshot first, then every change. Single consumer.
    nonisolated public let statusUpdates: AsyncStream<CaptureStatus>
    /// Every live short press candidate, in order. Single consumer.
    nonisolated public let shortPresses: AsyncStream<PressEvent>
    public internal(set) var status = CaptureStatus() {
        didSet { if status != oldValue { statusContinuation.yield(status) } }
    }

    /// `deviceID` is each kind of pendant's slot in the source store. Within it, receipts belong to a flash life chosen
    /// from the Pendant's serial and flash generation (`DeviceInfo`), so one life's receipts never vouch for another's.
    @preconcurrency
    public init(
        transport: any PendantTransport, sink: any PageSink,
        deviceID: @escaping @Sendable (DeviceKind) -> String = \.deviceID,
        deviceIDForPeripheral: (@Sendable (DeviceKind, UUID?) -> String)? = nil,
        configuration: CaptureConfiguration = CaptureConfiguration(), now: @escaping @Sendable () -> Date = Date.init,
        clock: any Clock<Duration> = ContinuousClock(),
        isLowPowerModeEnabled: @escaping @Sendable () -> Bool = { ProcessInfo.processInfo.isLowPowerModeEnabled },
        savedRecordingMode: Observed<Bool>? = nil,
        onRecordingModeChange: (@Sendable (Observed<Bool>?) -> Void)? = nil,
        event: @escaping @Sendable (String, [String: String]) -> Void = { _, _ in /* no-op */ },
        onLiveAudioPage: (@Sendable (StoredAudioPage) -> Void)? = nil
    ) {
        self.event = event
        self.onLiveAudioPage = onLiveAudioPage
        self.onRecordingModeChange = onRecordingModeChange
        self.lastPersistedRecordingMode = savedRecordingMode
        self.recording = RecordingControl(before: savedRecordingMode)
        self.transport = transport
        self.sink = sink
        deviceIDResolver = deviceIDForPeripheral ?? { kind, _ in deviceID(kind) }
        self.configuration = configuration
        self.now = now
        self.clock = clock
        self.isLowPowerModeEnabled = isLowPowerModeEnabled
        (statusUpdates, statusContinuation) = AsyncStream.makeStream(bufferingPolicy: .bufferingNewest(1))
        (shortPresses, shortPressContinuation) = AsyncStream.makeStream(bufferingPolicy: .unbounded)
        statusContinuation.yield(CaptureStatus())
    }

    /// Runs until the calling task is cancelled.
    public func run(knownDevice: UUID? = nil) async {
        let beating = Task {
            while true {
                stampBeat()
                do { try await clock.sleep(for: Self.beatInterval) } catch { break }
            }
        }
        defer { beating.cancel(); scanTask?.cancel() }
        await transport.start()
        await apply(connection.handle(.start(knownDevice: knownDevice)))
        for await event in transport.events {
            handling = event
            await handle(event)
            handling = nil
        }
    }

    /// Asks the Pendant to pause recording. Confirmed only by later telemetry. No-op while disconnected.
    public func requestPause() async { await requestRecording(.pause) }

    public func requestResume() async { await requestRecording(.resume) }

    /// Sets the recording light's brightness. UNVERIFIED on hardware, and nothing in a reply confirms it: returns only
    /// whether the command was written. `false` while disconnected.
    public func setLightBrightness(_ brightness: LightBrightness) async -> Bool {
        guard let generation = session?.generation else { return false }
        return await send(.setLEDBrightness(brightness.level), generation) != nil
    }

    /// Starts a drain cycle now if connected, or once the drain under way is done.
    public func syncNow() async {
        guard !isOffLinkForFirmwareUpdate else { return }
        guard let generation = session?.generation else {
            // An Omi rests between drains: a sync connects to it again.
            if case .resting = connection.state { await apply(connection.handle(.start(knownDevice: nil))) }
            return
        }
        if let drain = session?.drain, drain.downloadPaused, drain.queue.count <= Self.queuedPagesLowWater {
            await resumeDownloadIfReady(generation)
        } else if let current = session, current.kind == .omi,
            case .live(.phonePersisted) = current.omi.custodyState,
            current.drain == nil, current.omi.isOfflineDrainCaughtUp
        {
            await flushPhonePersistedLive(generation)
        } else {
            await startCycle(generation)
        }
    }

    /// Asks the Pendant for its status and nothing else: no clock set, no download, no control command (`watchLive`).
    /// No-op while disconnected, before the Pendant first answered, or while another query is still open.
    func refreshStatus() async {
        guard let current = session, current.hasReplied, current.queries.isEmpty, omiWindow == nil else { return }
        if current.kind == .omi, case .live(.phonePersisted) = current.omi.custodyState, current.drain == nil {
            await transport.readBattery()
            return
        }
        var meter = BackgroundBudgetMeter(.capturePoll)
        guard meter.admit() else { return }
        defer { event("background.budget", meter.fields) }
        await query(.refresh, current.generation)
        await transport.readBattery()
    }

    /// Start a full recording interval when the exercise is actually ready, even after slow local preparation.
    public func beginExercise(_ exercise: VoiceExercise) -> Bool {
        guard !isHeldForFirmwareUpdate, exercise.canSpeak(status, paired: connection.state.peripheral) else {
            return false
        }
        if case .batches = exercise.kind.traits.listening { restingSince = now() }
        return true
    }

    /// Automatic triggers share the off-link recording interval. Explicit sync and exercise collection bypass it.
    public func syncIfDue() async {
        guard !isHeldForFirmwareUpdate, !Task.isCancelled else { return }
        if case .resting = connection.state, case .caughtUp = status.sync {
            guard let restingSince, case .batches(let rest, let lowPowerRest) = status.deviceKind?.traits.listening,
                now().timeIntervalSince(restingSince) >= (isLowPowerModeEnabled() ? lowPowerRest : rest)
            else { return }
        }
        await syncNow()
    }

    /// While the Pendant screen is shown: a cycle now, then a status every `liveRefresh`, never faster. Pages arrive as
    /// the Pendant seals them (about every 1.5 s while it stores audio) on the stream every drain leaves open; each
    /// status reply also fetches what the stream did not bring (`catchUp`). Low Power Mode polls every 30 seconds.
    /// Returns when the calling task is cancelled.
    public func watchLive() async {
        guard !isWatchingLive else { return }
        isWatchingLive = true
        defer { isWatchingLive = false }
        await syncIfDue()
        var retriedPage: UInt64?
        while true {
            do {
                try await clock.sleep(for: isLowPowerModeEnabled() ? Self.lowPowerLiveRefresh : Self.liveRefresh)
            } catch {
                break
            }
            if case .caughtUp = status.sync {
                retriedPage = nil
                if case .resting = connection.state {
                    await syncIfDue()
                    continue
                }
            }
            guard case .resting(let device) = connection.state, case .failed(.incomplete(let page)) = status.sync,
                retriedPage.map({ page > $0 }) ?? true
            else {
                await refreshStatus()
                continue
            }
            // Older Omis need time off the link to record. Retry once per advancing cursor, only while
            // this screen is active and only if nobody started a different sync or an update in the meantime.
            let generation = connection.generation
            do { try await clock.sleep(for: Self.liveRefresh) } catch { return }
            guard !Task.isCancelled, !isHeldForFirmwareUpdate, connection.generation == generation,
                connection.state == .resting(device), status.sync == .failed(.incomplete(missingFrom: page))
            else { continue }
            retriedPage = page
            await syncNow()
        }
    }

    /// While the app is in the foreground: a cycle every `resyncInterval`, in case a Pendant event was missed. Never
    /// relied on in the background, where iOS suspends timers. Returns when the calling task is cancelled.
    public func resyncWhileActive() async {
        while (try? await clock.sleep(for: configuration.resyncInterval)) != nil {
            await syncIfDue()
        }
    }

    /// The fastest status cadence the app ever asks for, only while a screen watches.
    public static let liveRefresh: Duration = .seconds(5)

    /// Owner retry or a connect to a newly paired Pendant (`device`); `kind` narrows the scan to the model he picked.
    public func reconnect(to device: UUID? = nil, scanning kind: DeviceKind? = nil, retrying id: UUID? = nil) async {
        guard !isOffLinkForFirmwareUpdate else { return }
        if let id {
            await apply(connection.handle(.retryPairing(id)))
            return
        }
        scanKind = kind
        await apply(connection.handle(device.map { .start(knownDevice: $0) } ?? .discover))
    }

    /// The owner pairs a pendant with this phone: a scan, even with one remembered (`ConnectionEvent.pair`).
    public func pair(scanning kind: DeviceKind? = nil) async {
        guard !isOffLinkForFirmwareUpdate else { return }
        scanKind = kind
        await apply(connection.handle(.pair))
    }

    /// The owner picked his pendant among several heard (`ConnectionState.choosing`).
    public func choose(_ id: UUID) async { await take(.choose(id)) }

    /// What was known of the remembered pendant is never said of another one pairing takes in its place.
    private func take(_ event: ConnectionEvent) async {
        let remembered = connection.device
        let effects = connection.handle(event)
        if let remembered, connection.device != remembered { startFresh() }
        await apply(effects)
    }

    /// Holds the pendant for a firmware update, before its link is up (first setup reads its version first) or while
    /// it is connected: from now on nothing is written to it until `releaseFirmwareUpdateHold`.
    public func holdForFirmwareUpdate() {
        isHeldForFirmwareUpdate = true
        if let current = session, current.kind == .omi {
            let wasSubscribingOrLive: Bool =
                switch current.omi.custodyState {
                case .subscribing, .live: true
                default: false
                }
            rescuePhonePersistedLiveFrames()
            current.omi.idleFlushTask?.cancel()
            session?.omi.idleFlushTask = nil
            session?.omi.idleDeadline = nil
            session?.omi.frames = []
            session?.omi.batchStartMillis = nil
            if case .awaitingAck(let id) = current.omi.custodyState, var codec = current.codec as? OmiCodec {
                codec.cancelCustodyEnable(id)
                session?.codec = codec
            }
            session?.omi.custodyState = .inactive
            status.isOmiLive = false
            if wasSubscribingOrLive { Task { await self.transport.setOmiLiveStreaming(false) } }
        }
    }

    /// While held: lets go of its link or pending connect (resting, as after a drain) and stays off it until the
    /// release, so the uploader's own link is the only one, as Omi's app does before an update. Returns `linksUp` now:
    /// every link after it follows the release. The release connects again.
    @discardableResult
    public func releaseLinkForFirmwareUpdate() async -> Int {
        guard isHeldForFirmwareUpdate else { return status.linksUp }
        isOffLinkForFirmwareUpdate = true
        if let peripheral = connection.state.peripheral { await apply(connection.handle(.release(peripheral))) }
        return status.linksUp
    }

    /// Ends the hold and syncs as usual. `afterUpdate`: the Omi may run other firmware now, so Device Information is
    /// read again on its next link. Off the link, the release opens a fresh one to the known Omi; else a link the
    /// firmware gate hasn't admitted is checked first, and with no link nothing is started.
    public func releaseFirmwareUpdateHold(afterUpdate: Bool) async {
        guard isHeldForFirmwareUpdate else { return }
        isHeldForFirmwareUpdate = false
        let wasOffLink = isOffLinkForFirmwareUpdate
        isOffLinkForFirmwareUpdate = false
        if afterUpdate {
            status.firmwareRevision = nil
            status.firmwareReadOnLink = nil
            status.modelNumber = nil
        }
        if wasOffLink {
            // Restarts what being off the link suppressed: a connect to the known pendant, or the scan a Replace began.
            await apply(connection.handle(.start(knownDevice: nil)))
            return
        }
        guard let current = session else { return }
        // The firmware gate stays the one way in: a link it hasn't admitted yet is checked first.
        guard current.isFirmwareChecked else { await checkFirmware(current.generation); return }
        watchHandshake(current.generation)
        await startCycle(current.generation)
    }

    /// The owner's Check again after an update: connects to the known pendant.
    public func reconnectAfterFirmwareUpdate() async {
        if case .ready = connection.state {
            await transport.readBattery()
        } else {
            await reconnect()
        }
    }

    /// Abandon an unfinished pairing without starting another scan, and wait for the `remembered` pendant again.
    public func cancelPairing(returningTo remembered: UUID? = nil) async {
        await apply(connection.handle(.cancelPairing(returningTo: remembered)))
    }

    /// Replaces the Pendant: drops saved state and scans for any model again.
    public func forget(scanning kind: DeviceKind? = nil) async {
        scanKind = kind
        await apply(connection.handle(.forget))
        startFresh()
    }

    private func startFresh() {
        pressGate = PressGate()
        recording = RecordingControl()
        var fresh = CaptureStatus()
        fresh.connection = connection.state
        fresh.foundPendant = connection.found
        fresh.linksUp = status.linksUp
        fresh.saved = status.saved
        status = fresh
    }

    /// Waits for in-flight page persistence, including work from ended connections.
    func waitForPersistence() async {
        while let task = persistTasks.popLast() { await task.value }
    }

    // MARK: Transport events

    private func handle(_ event: TransportEvent) async {
        switch event {
        case .availability(let availability): await apply(connection.handle(.availability(availability)))
        case .discovered(let heard): await take(.discovered(heard))
        case .restored(let id): await apply(connection.handle(.restored(id)))
        case .linkUp(let id):
            // A link that came up anyway (a connect already under way) is let go of at once.
            guard !isOffLinkForFirmwareUpdate else { await transport.disconnect(); return }
            status.lastContact = now()
            status.linksUp += 1
            linkRevision = nil
            linkHasBatteryLevel = false
            // A model and charge state from an earlier link never count, like its revision.
            status.modelNumber = nil
            status.charging = nil
            await apply(connection.handle(.linkUp(id)))
        case .ready(let id, let kind):
            guard !isOffLinkForFirmwareUpdate else { return }
            status.deviceKind = kind
            await apply(connection.handle(.ready(id)))
        case .firmwareRevision(let revision):
            guard !isOffLinkForFirmwareUpdate else { return }
            linkRevision = revision
            status.firmwareRevision = revision
            status.firmwareReadOnLink = status.linksUp
            if let current = session, !current.isFirmwareChecked { await admit(revision, current.generation) }
        case .modelNumber(let model): if !isOffLinkForFirmwareUpdate { status.modelNumber = model }
        case .pairingRequired(let id): await apply(connection.handle(.pairingRequired(id)))
        case .disconnected(let id, let reason):
            if session?.peripheral == id, session?.drain != nil, omiWindow != nil {
                status.omiTransfer.interrupt(.linkLost)
            }
            await apply(connection.handle(.disconnected(id, reason)))
        case .batteryLevel(let level):
            guard !isOffLinkForFirmwareUpdate else { return }
            status.lastContact = now()
            linkHasBatteryLevel = true
            status.batteryPercent = Observed(level, at: now())
            status.batteryReadOnLink = status.linksUp
            if let current = session, current.isLetGoAwaitingBattery { await letGoTooOld(current.generation) }
        case .chargingStatus(let isCharging):
            guard !isOffLinkForFirmwareUpdate else { return }
            if let isCharging {
                status.lastContact = now()
                status.charging = Observed(isCharging ? .charging : .notCharging, at: now())
            } else {
                status.charging = nil
            }
        case .notification(let data): await receive(data)
        case .omiLiveAudio(let data): handleOmiLiveAudio(data)
        case .omiButton(let data): await handleOmiButton(data)
        case .omiLiveStreamingChanged(let enabled): await handleOmiLiveStreamingChanged(enabled)
        }
    }

    func apply(_ effects: [ConnectionEffect]) async {
        if status.connection != connection.state {
            // Release follows the last ACK. Never start the recording interval at an earlier caughtUp report.
            if case .resting = connection.state, case .caughtUp = status.sync, !isHeldForFirmwareUpdate {
                restingSince = now()
            } else {
                restingSince = nil
            }
        }
        status.connection = connection.state
        status.foundPendant = connection.found
        for effect in effects {
            switch effect {
            case .scan:
                guard !isOffLinkForFirmwareUpdate else { continue }
                scanTask?.cancel()
                scanMeter = BackgroundBudgetMeter(.discovery)
                _ = scanMeter?.admit()
                scanAttempt += 1
                let attempt = scanAttempt
                await transport.scan(for: scanKind)
                scanTask = Task {
                    do { try await clock.sleep(for: Self.scanBudget) } catch { return }
                    guard attempt == scanAttempt else { return }
                    await apply(connection.handle(.scanTimedOut))
                }
            case .stopScan:
                if connection.state == .scanTimedOut { scanMeter?.stoppedAtWallLimit() }
                if let scanMeter { event("background.budget", scanMeter.fields) }
                scanMeter = nil
                scanAttempt += 1
                scanTask?.cancel()
                scanTask = nil
                await transport.stopScan()
            case .connect(let id): if !isOffLinkForFirmwareUpdate { await transport.connect(id) }
            case .disconnect: await transport.disconnect()
            case .sessionStarted(let id, let generation):
                // `ready` names the kind before a session starts. Without one nothing is read, stored or acknowledged.
                guard let kind = status.deviceKind else { await transport.disconnect(); continue }
                session = Session(
                    generation: generation, peripheral: id, kind: kind, codec: kind.makeCodec(),
                    isFirmwareChecked: !kind.traits.hasFirmwareGate)
                watchStall(generation)
                if kind.traits.hasFirmwareGate {
                    await checkFirmware(generation)
                } else {
                    watchHandshake(generation)
                    await startCycle(generation)
                }
            case .sessionEnded: endSession()
            }
        }
    }

    private func endSession() {
        // Pages that arrived are still stored: an Omi on 3.0.21 freed them on delivery. Nothing here ACKs; the drain
        // and partial fragments belong to the connection and go.
        rescuePhonePersistedLiveFrames()
        session?.omi.idleFlushTask?.cancel()
        if let drain = session?.drain, !drain.queue.isEmpty {
            let rescue = Task {
                for page in drain.queue {
                    _ = try? await settle(page, base: drain.life.base(for: page.index), kind: drain.kind)
                }
            }
            persistTasks = persistTasks.suffix(15) + [rescue]
        }
        resolvePressCheck(nil)
        session = nil
        status.isOmiLive = false
        // Charge status holds only while the link that reported it is up; never retain a disconnected charger flag.
        status.charging = nil
        applyRecordingState(recording.handle(.connectionLost))
        switch status.sync {
        case .caughtUp, .failed, .idle: break
        default: status.sync = .idle
        }
    }

    private func receive(_ data: Data) async {
        guard var current = session else { return }
        status.lastContact = now()
        let messages: [PendantMessage]
        do {
            messages = try current.codec.decode(data)
        } catch {
            // A malformed message is dropped; an unacked page is re-delivered next drain.
            session?.codec = current.codec
            status.droppedMessages += 1
            return
        }
        current.hasReplied = true
        session = current
        status.lastReply = now()
        if let codec = current.codec as? OmiCodec {
            if let code = codec.rejection { status.omiTransfer.lastRejection = code }
            if let window = codec.window, window.outcome != nil, let drain = current.drain, !drain.isPersisting {
                await settleWindow(current.generation, drain.id)
            }
            if let ack = codec.lastCustodyAck {
                await handleOmiCustodyAck(ack, current.generation)
            }
            if let mark = codec.lastLiveMark {
                await handleOmiLiveMark(ringID: mark.ringID, ringSeq: mark.ringSeq, current.generation)
            }
        }
        for message in messages { await handle(message, generation: current.generation) }
    }

    private func handle(_ message: PendantMessage, generation: UInt64) async {
        if let response = message.response, let failure = response.failure, let id = response.requestID,
            id == session?.controlRequest
        {
            await applyRecording(.commandRejected(String(describing: failure), at: now()), generation)
        }
        if let id = message.response?.requestID, let target = session?.acksInFlight.removeValue(forKey: id) {
            // Refused (an Omi's ring cleared since the read, status 11): nothing was freed. Its records stay in this
            // flash life; the next connection's INFO names the new ring, which starts a new one.
            if message.response?.failure == nil { status.lastAcknowledgedIndex = target }
            await letGoIfWaiting(generation)
            await resumeDownloadIfReady(generation)
            await negotiateOmiLiveIfReady(generation)
        }
        switch message.content {
        case .storageBuffer(let page):
            await observe(page, generation)
            await enqueue(page, generation)
        case .deviceStatus(let deviceStatus):
            await statusReceived(deviceStatus, requestID: message.response?.requestID, generation)
        case .battery(let battery): updateBattery(battery)
        case .button(let button):
            status.lastButton = Observed(button.event, at: now())
            let received = Int64(now().timeIntervalSince1970 * 1000)
            let previousPresses: UInt64? = session?.shortPresses
            if let offset = PressClock.offset(
                button, previousPresses: previousPresses, receivedAtMillis: received)
            {
                session?.clockOffsetMillis = offset
            }
            let acceptedAt: CaptureInstant? = pressGate.accept(
                button, previousPresses: previousPresses, clockOffsetMillis: session?.clockOffsetMillis,
                receivedAtMillis: received)
            session?.shortPresses = button.shortPressesSinceBoot
            // Short press submits the preceding spoken request and NEVER toggles recording, even while paused.
            // Long press alone toggles recording via firmware.
            let mode: PressMode =
                switch recording.state {
                case .paused: .paused
                case .recording: .recording
                case .unknown, .pauseRequested, .resumeRequested, .failed: .unknown
                }
            if let acceptedAt {
                shortPressContinuation.yield(
                    PressEvent(
                        at: acceptedAt, mode: mode, stamp: button.eventTimestampMillis,
                        counter: button.shortPressesSinceBoot))
                await catchUp(generation)
                if mode != .paused {
                    schedulePressFollowUp(generation)
                }
            }
            if button.event == .long { await applyRecording(.firmwareToggle(at: now()), generation) }
        case .deviceInfo(let info): await identified(info, generation)
        case .setCurrentTimeResponse, .other: break
        }
    }

    // MARK: Commands and status

    /// Encodes before the first await so request ids are registered before any reply can arrive.
    @discardableResult
    func send(_ command: PendantCommand, _ generation: UInt64, purpose: StatusPurpose? = nil) async
        -> Int64?
    {
        guard !isHeldForFirmwareUpdate, var current = session, current.generation == generation,
            current.isFirmwareChecked,
            let (writes, requestID) = current.codec.encode(command)
        else { return nil }
        if let purpose { current.queries.append((requestID, purpose)) }
        if case .acknowledge(let target) = command, current.codec.awaitsAcknowledgeReply {
            current.acksInFlight[requestID] = target
        }
        session = current
        if case .setDownloadMode(.download) = command, omiWindow != nil { status.omiTransfer.reads += 1 }
        writesInFlight += 1
        defer { writesInFlight -= 1 }
        do {
            for (target, bytes) in writes { try await transport.write(bytes, to: target) }
            return requestID
        } catch .insufficientAuthentication {
            await apply(connection.handle(.pairingRequired(current.peripheral)))
        } catch {
            // Delivery failed; the disconnect event that follows ends the session.
        }
        return nil
    }

    /// The firmware gate: an Omi older than `OmiFirmware.oldestSpoken` never answers INFO, so it is never drained:
    /// nothing is sent to it until this connection read a revision Life speaks. The revision arrives apart from
    /// `.ready`, so it waits `replyTimeout` at most, and unknown then is too old (fails closed). Too old lets go of the
    /// link without reconnecting (`.busyElsewhere`) until the owner's Try again.
    private func checkFirmware(_ generation: UInt64) async {
        if let linkRevision { await admit(linkRevision, generation); return }
        let timeout = configuration.replyTimeout
        Task {
            try? await clock.sleep(for: timeout)
            await self.firmwareTimedOut(generation)
        }
    }

    private func firmwareTimedOut(_ generation: UInt64) async {
        guard let current = session, current.generation == generation, !current.isFirmwareChecked else { return }
        await admit(nil, generation)
    }

    private func admit(_ revision: String?, _ generation: UInt64) async {
        guard let current = session, current.generation == generation, !current.isFirmwareChecked else { return }
        guard !OmiFirmware.isTooOld(revision) else {
            // What the screen names: this link's revision, or none read.
            status.firmwareRevision = revision
            // Its battery first, when it has a revision an update may take: the update's card needs it, and nothing
            // else reads it on a link the gate lets go of. Bounded: no read lets go all the same.
            guard revision != nil, !linkHasBatteryLevel else { await letGoTooOld(generation); return }
            session?.isLetGoAwaitingBattery = true
            await transport.readBattery()
            let wait = Self.batteryWaitBeforeLetGo
            Task {
                do { try await clock.sleep(for: wait) } catch { return }
                await self.letGoTooOld(generation)
            }
            return
        }
        session?.isFirmwareChecked = true
        // At setup the first sync is held. Fetch the battery directly so Update now can become available.
        if isHeldForFirmwareUpdate, !linkHasBatteryLevel { await transport.readBattery() }
        guard session?.generation == generation else { return }
        if OmiFirmware.is3021Firmware(revision) {
            var codec = OmiCodec()
            codec.omi3021ReadWindows = true
            session?.codec = codec
        }
        watchHandshake(generation)
        await startCycle(generation)
    }

    /// The firmware gate lets go of this link until the owner's Try again (`.busyElsewhere`).
    private func letGoTooOld(_ generation: UInt64) async {
        guard let current = session, current.generation == generation, !current.isFirmwareChecked else { return }
        await apply(connection.handle(.firmwareTooOld(current.peripheral)))
    }

    /// Omi 3.0.21 can wait five seconds for storage to remount before answering INFO. Give it the
    /// full reply window. Silence alone does not identify another host.
    private func watchHandshake(_ generation: UInt64) {
        let isSlow = session?.kind.traits.isSlowToAnswer == true
        let timeout = isSlow ? configuration.replyTimeout : configuration.handshakeTimeout
        Task {
            try? await clock.sleep(for: timeout)
            await self.handshakeTimedOut(generation)
        }
    }

    /// On 20 Oct the link stayed up for 10 h while the app handled none of the Pendant's messages and sent it nothing:
    /// the run loop was parked on an await that never returned, which one is unknown. Dropping the link frees a parked
    /// write (the transport resets on disconnect) and stops the transport buffering notifications; a loop parked
    /// elsewhere reconnects when it returns. Either way the reconnect drains from the oldest unacked page. Timers run whenever iOS resumes the app, which the Pendant's messages do every few minutes.
    private func watchStall(_ generation: UInt64) {
        Task {
            while let wait = await self.untilStall(generation) { try? await clock.sleep(for: wait) }
        }
    }

    /// How long until this connection would stall, or `nil` once it is gone or has stalled.
    private func untilStall(_ generation: UInt64) async -> Duration? {
        guard let current = session, current.generation == generation else { return nil }
        let silent = now().timeIntervalSince(status.lastContact ?? .distantPast)
        let timeout = TimeInterval(configuration.stallTimeout.components.seconds)
        guard silent >= timeout else { return .seconds(timeout - silent) }
        let parkedIn = handling.map { String(String(describing: $0).prefix(40)) }
        status.lastStall = Observed(
            Stall(silentSeconds: Int(silent), parkedIn: parkedIn, writesInFlight: writesInFlight), at: now())
        await apply(connection.handle(.stalled(current.peripheral)))
        return nil
    }

    private func handshakeTimedOut(_ generation: UInt64) async {
        guard !isHeldForFirmwareUpdate, let current = session, current.generation == generation, !current.hasReplied
        else { return }
        await apply(connection.handle(.unresponsive(current.peripheral)))
    }

    /// Fetches status shortly after a live short press so a quiet/VAD-paused pendant still advances `storage.at`
    /// past `savedMarginMillis` without waiting for a foreground cycle.
    func schedulePressFollowUp(_ generation: UInt64) {
        Task {
            for delay in [Duration.milliseconds(1_800), Duration.milliseconds(1_600)] {
                guard (try? await clock.sleep(for: delay)) != nil else { return }
                guard let current = session, current.generation == generation else { return }
                if current.kind == .omi {
                    if case .live(.phonePersisted) = current.omi.custodyState,
                        current.drain == nil, current.omi.isOfflineDrainCaughtUp
                    {
                        await flushPhonePersistedLive(generation)
                    } else {
                        await startCycle(generation)
                    }
                } else {
                    await refreshStatus()
                    await catchUp(generation)
                }
            }
        }
    }

    /// Asks the Limitless Pendant one numbered status query right at a short press to prove silence,
    /// returning the page currently being written (`life.base + storage.newestPage`) only when the numbered reply
    /// says `NOT_RECORDING`. Never overlaps another open status query or disturbs an active drain.
    public func checkPressSilence() async -> UInt64? {
        guard !isHeldForFirmwareUpdate, let current = session,
            current.kind == .limitless, current.hasReplied, current.queries.isEmpty,
            current.drain == nil, current.life != nil, current.pressCheck == nil
        else { return nil }
        let generation = current.generation
        session?.pressCheck = .sending
        guard let requestID = await send(.getDeviceStatus, generation, purpose: .pressCheck) else {
            if session?.generation == generation { resolvePressCheck(nil) }
            return nil
        }
        guard session?.generation == generation else { return nil }
        if case .resolved(let page) = session?.pressCheck {
            session?.pressCheck = nil
            return page
        }
        expireQuery(requestID, generation, after: min(configuration.replyTimeout, .seconds(2)))
        return await withCheckedContinuation { continuation in
            guard session?.generation == generation else {
                continuation.resume(returning: nil)
                return
            }
            if case .resolved(let page) = session?.pressCheck {
                session?.pressCheck = nil
                continuation.resume(returning: page)
            } else {
                session?.pressCheck = .suspended(requestID: requestID, continuation: continuation)
            }
        }
    }

    private func resolvePressCheck(_ writingPage: UInt64?) {
        guard let current = session?.pressCheck else { return }
        switch current {
        case .sending:
            session?.pressCheck = .resolved(writingPage)
        case .resolved:
            break
        case .suspended(_, let continuation):
            session?.pressCheck = nil
            continuation.resume(returning: writingPage)
        }
    }

    func query(_ purpose: StatusPurpose, _ generation: UInt64) async {
        guard let requestID = await send(.getDeviceStatus, generation, purpose: purpose) else { return }
        expireQuery(requestID, generation, after: configuration.replyTimeout)
    }

    private func expireQuery(_ requestID: Int64, _ generation: UInt64, after timeout: Duration) {
        Task {
            try? await clock.sleep(for: timeout)
            await self.queryTimedOut(requestID, generation)
        }
    }

    private func queryTimedOut(_ requestID: Int64, _ generation: UInt64) async {
        guard let current = session, current.generation == generation,
            let index = current.queries.firstIndex(where: { $0.id == requestID })
        else { return }
        let purpose = current.queries[index].purpose
        session?.queries.remove(at: index)
        switch purpose {
        case .drain where !current.hasReplied:
            // Writes are silently dropped when another host holds the bond.
            await apply(connection.handle(.unresponsive(current.peripheral)))
        case .drain:
            // The next Pendant event or foreground cycle tries again.
            status.sync = .failed(.noReply)
            await letGo(generation)
        case .resumeDownload:
            status.sync = .failed(.noReply)
            // On a persistent Omi link, clear the wedged paused drain so the next LIVE_MARK or cycle starts a fresh
            // INFO -> READ instead of staying paused forever while live notifications refresh lastContact.
            if current.kind == .omi, sessionHoldsLink(current) {
                session?.drain = nil
            }
        case .confirmRecording, .refresh:
            break
        case .pressCheck:
            resolvePressCheck(nil)
        }
    }

    private func statusReceived(_ deviceStatus: DeviceStatus, requestID: Int64?, _ generation: UInt64) async {
        let at = now()
        if let battery = deviceStatus.battery { updateBattery(battery) }
        // Match our query by request id; an unnumbered reply takes the oldest non-pressCheck open query.
        // A press silence check requires a numbered reply so unsolicited pushes never satisfy it.
        var purpose: StatusPurpose?
        if let queries = session?.queries,
            let index = requestID.map({ id in queries.firstIndex { $0.id == id } })
                ?? queries.firstIndex(where: { $0.purpose != .pressCheck })
        {
            purpose = queries[index].purpose
            session?.queries.remove(at: index)
        }
        if purpose == .pressCheck {
            let writingPage: UInt64? =
                if deviceStatus.recording?.state == .notRecording, let storage = deviceStatus.storage,
                    storage.newestPage >= 0, let base = session?.life?.base
                {
                    base + UInt64(storage.newestPage)
                } else {
                    nil
                }
            resolvePressCheck(writingPage)
        }
        // Encode READ before any storage await: persistence may advance the ring while status is being read.
        if purpose == .resumeDownload, deviceStatus.storage != nil,
            session?.generation == generation, session?.drain?.downloadPaused == true
        {
            session?.drain?.downloadPaused = false
            await send(.setDownloadMode(.download), generation)
        }
        if let observed = deviceStatus.recording {
            let event = RecordingEvent.telemetry(observed.state, at: at, answersControl: purpose == .confirmRecording)
            await applyRecording(event, generation)
        }
        // The Pendant may take a moment to apply a pause or resume: ask again until it reports it or the deadline.
        if purpose == .confirmRecording, recording.pendingIntent != nil { pollConfirmation(generation) }
        guard let storage = deviceStatus.storage else {
            if purpose == .drain { status.sync = .failed(.noReply) } else { await catchUp(generation) }
            return
        }
        status.storage = Observed(storage, at: at)
        sound.observe(storage, now: at)
        status.soundActivity = sound.activity
        guard var life = session?.life, let kind = session?.kind else { return }
        // On a persistent custody Omi link, a ring cleared while connected reports a new `ring_id` on the next INFO.
        if purpose == .drain, kind == .omi, let ringID = (session?.codec as? OmiCodec)?.ring?.ringID,
            let previous = session?.omi.ringID, ringID != previous
        {
            do {
                let newLife = try await sink.flashLife(
                    deviceID: deviceID, evidence: DeviceInfo(omiRingID: ringID).flashLifeEvidence)
                if session?.generation == generation {
                    session?.omi.ringID = ringID
                    session?.life = newLife
                    session?.verified = nil
                    session?.streamedThrough = nil
                    life = newLife
                }
            } catch {
                event("omi.ring_life_failed", ["error": String(describing: error)])
            }
        }
        let base = life.base
        // A ring's numbers never fall: a write number at or below the newest this life holds is a new ring, so its
        // records get a flash life of their own before any is read.
        if purpose == .drain, kind.restartsNumbersWhenCleared,
            let newest = (try? await sink.newestIndex(deviceID: deviceID, in: life)),
            storage.newestPage + 1 <= Int64(newest - base)
        {
            let write = storage.newestPage + 1
            await startNewFlashLife("the ring’s write number \(write) is below what the phone holds", generation)
            return
        }
        if purpose == .drain, let set = session?.clockSet {
            session?.clockSet = nil
            await recordClockSync(set, after: storage, base: base)
        }
        let savedThrough = await savedRun(in: life, from: storage.oldestPage)
        guard session?.generation == generation, session?.life == life else { return }
        let unsaved = updateBacklog(storage, savedThrough: savedThrough, at: at)
        // Any other status (a push after a state change, a refresh, a confirmation) is a Pendant event.
        if purpose == .resumeDownload { return }
        if purpose == .drain {
            await beginDrain(storage, unsaved: unsaved, generation)
        } else {
            await catchUp(generation)
        }
    }

    /// A page is stamped when it opens and `newestPage` is the one being written at the set, so `newestPage + 1` is the
    /// first page the new clock stamped: the sync's anchor (verified on the owner's Pendant). The epoch it closes is corrected only when a trusted press
    /// measured the RTC before the set; otherwise it stays uncorrected. A failed write only costs drift correction.
    private func recordClockSync(
        _ set: (phoneMillis: Int64, deviceMillisBeforeSet: Int64?), after storage: StorageState, base: UInt64
    )
        async
    {
        let first = base + max(storage.oldestPage, UInt64(max(storage.newestPage + 1, 0)))
        try? await sink.recordClockSync(
            ClockSync(
                firstPageIndex: first, phoneMillis: set.phoneMillis, deviceMillisBeforeSet: set.deviceMillisBeforeSet),
            deviceID: deviceID)
    }

    /// Every page counts, in a drain or not: a replayed one is too old to change the sound line. Its sign of the
    /// firmware's mode waits for the end of the drain, so a replay's history never flips recording on and off; a live
    /// page outside a drain applies at once.
    private func observe(_ page: StorageBuffer, _ generation: UInt64) async {
        // ponytail: a second decode of each page; fold into `settle` if replays show up in profiles.
        guard page.error == nil, let data = page.flashPage, let flash = try? FlashPage(decoding: data) else { return }
        let at = now()
        sound.observe(flash, index: page.index, now: at)
        status.soundActivity = sound.activity
        if flash.hasLiveSessionMarker(now: at) { await catchUp(generation) }
        guard let mode = flash.recordingMode else { return }
        let inDrain: Void? = updateDrain(generation, nil) { drain in
            if drain.flashMode.map({ !(mode.at < $0.at) }) ?? true { drain.flashMode = mode }
        }
        if inDrain == nil, abs(at.timeIntervalSince(mode.at)) <= SoundEvidence.liveWindow {
            await applyRecording(.flash(mode), generation)
        }
    }

    /// The level comes from the standard 0x2A19 characteristic when it answered on this connection (the research
    /// prefers it); otherwise from `soc` here. ponytail: `soc` as a 0–100 percentage is UNVERIFIED on hardware, so
    /// anything outside that range is ignored.
    private func updateBattery(_ battery: BatteryStatus) {
        if !linkHasBatteryLevel, let soc = battery.stateOfCharge,
            Self.batteryStateOfChargeRange.contains(soc)
        {
            status.batteryPercent = Observed(Int(soc), at: now())
            status.batteryReadOnLink = status.linksUp
        }
        guard let state = battery.chargeState else { return }
        status.charging = Observed(battery.isCharging == true ? .charging : .unverified(state), at: now())
    }

    func savedRun(in life: FlashLife, from oldest: UInt64) async -> (device: UInt64, stored: UInt64)? {
        let slot = deviceID
        return try? await life.contiguousRun(from: oldest, through: (1 << 40) - 1) { [sink] index in
            try await sink.savedIndex(deviceID: slot, startingAt: index)
        }
    }

    /// Returns the unsaved pages: the newest ones, past the run the phone has (`PageSink.savedIndex`: held pages
    /// count as saved).
    @discardableResult
    func updateBacklog(_ storage: StorageState, savedThrough stored: (device: UInt64, stored: UInt64)?, at: Date)
        -> UInt64
    {
        let beforeOldest = Int64(storage.oldestPage) - 1
        let savedThrough = max(stored.map { Int64(clamping: $0.device) } ?? beforeOldest, beforeOldest)
        let unsaved = UInt64(max(0, storage.newestPage - savedThrough))
        status.backlog = Observed(
            Backlog(
                pages: unsaved, estimatedDuration: secondsPerPage.map { .seconds($0 * Double(unsaved)) },
                savedPage: stored?.stored),
            at: at)
        return unsaved
    }

    /// The audio a page holds on average, from the pages measured so far; `nil` before the first.
    var secondsPerPage: Double? {
        measuredAudio.pages > 0 ? measuredAudio.seconds / Double(measuredAudio.pages) : nil
    }

    // MARK: Recording control

    private func requestRecording(_ intent: RecordingIntent) async {
        guard let generation = session?.generation else { return }
        await applyRecording(.requested(intent, at: now()), generation)
    }

    func applyRecording(_ event: RecordingEvent, _ generation: UInt64) async {
        let effects = recording.handle(event)
        applyRecordingState(effects)
        for effect in effects {
            switch effect {
            case .send(let command):
                let requestID = await send(command, generation)
                session?.controlRequest = requestID
            case .confirmByStatusQuery:
                let request = recording.state
                await query(.confirmRecording, generation)
                let timeout = configuration.replyTimeout
                Task {
                    try? await clock.sleep(for: timeout)
                    self.confirmationDeadline(for: request, generation)
                }
            case .refreshStatus:
                await query(.refresh, generation)
            case .confirmed(let kind, let at):
                // A failed write only costs a split; capture goes on.
                let change = RecordingChange(kind, at: CaptureInstant(millis: Int64(at.timeIntervalSince1970 * 1000)))
                try? await sink.recordRecordingChange(change, deviceID: deviceID)
            case .alertUnexpectedStop:
                break
            }
        }
    }

    /// Fails only the request it was set for; a newer request has its own deadline.
    private func confirmationDeadline(for request: RecordingState, _ generation: UInt64) {
        guard session?.generation == generation, recording.state == request else { return }
        applyRecordingState(recording.handle(.confirmationTimedOut(at: now())))
    }

    private func pollConfirmation(_ generation: UInt64) {
        let interval = configuration.confirmationPollInterval
        Task {
            try? await clock.sleep(for: interval)
            await self.confirmationPollDue(generation)
        }
    }

    private func confirmationPollDue(_ generation: UInt64) async {
        guard session?.generation == generation, recording.pendingIntent != nil else { return }
        await query(.confirmRecording, generation)
    }

    private func applyRecordingState(_ effects: [RecordingEffect]) {
        status.recording = recording.state
        status.lastKnownRecording = recording.lastObserved
        let persisted = recording.persistedMode
        if persisted != lastPersistedRecordingMode {
            lastPersistedRecordingMode = persisted
            onRecordingModeChange?(persisted)
        }
        if effects.contains(.alertUnexpectedStop) { status.incidents.insert(.recordingStoppedUnexpectedly) }
        // The alert is the failed request itself (`RecordingControl` keeps it until the owner is served or acts again).
        if case .failed(let failure, _) = recording.state {
            status.incidents.insert(.recordingControlFailed(failure))
        } else {
            clearIncidents { if case .recordingControlFailed = $0 { true } else { false } }
        }
        if case .recording = recording.state {
            clearIncidents { if case .recordingStoppedUnexpectedly = $0 { true } else { false } }
        }
    }

    func clearIncidents(where matches: (CaptureIncident) -> Bool) {
        status.incidents = status.incidents.filter { !matches($0) }
    }

    /// The source store has no page waiting on the owner (`SourceStore.hasPagesWaitingOnOwner`): the ones drains met
    /// were resolved.
    public func clearPageIncidents() {
        clearIncidents(where: \.holdsPages)
    }
}

extension FlashPage {
    /// A storage-session marker the sound detector wrote within `SoundEvidence.liveWindow` of now: a live state
    /// change, not history from a replay.
    fileprivate func hasLiveSessionMarker(now: Date) -> Bool {
        guard let opened = timestampMillis, opened > ClockModel.earliestPlausibleMillis else { return false }
        return chunks.contains { chunk in
            guard let storage = chunk.storage, storage.didStartSession || storage.didStopSession else { return false }
            let at = Date(timeIntervalSince1970: (Double(opened) + Double(max(chunk.timeOffsetMillis ?? 0, 0))) / 1000)
            return abs(now.timeIntervalSince(at)) <= SoundEvidence.liveWindow
        }
    }
}
