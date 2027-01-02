import LifeOnboarding
import Wire
import CaptureTypes
import LifeWire
import MacLink
import AudioPipeline
import Capture
import CoreBluetooth
import Foundation
import Glance
import Incidents
import MetricKit
import Observation
import OwnerSettings
import PendantProtocol
import ServerAPI
import SourceStore
import Timeline
import Upload
import UIKit

/// Capture feature store: owns the raw source store and the Pendant drain, and publishes what the UI needs as plain facts. Create it once, as early as possible at launch (see

extension CaptureStore {
    // MARK: Wiring

    func boot(_ transport: any PendantTransport, directory: URL, knownDevice: UUID?) {
        pressAudio.setEnabled(false)
        heyLifeLiveWords.reset()
        let store: SourceStore
        do {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            try FileManager.default.setAttributes([.protectionKey: Self.protection], ofItemAtPath: root.path)
            let deviceIDCutover = knownDevice.map { (Self.pairedKind.deviceID, Self.pairedKind.deviceID(for: $0)) }
            store = try SourceStore(
                directory: directory, fileProtection: Self.protection, migrateDeviceID: deviceIDCutover)
        } catch {
            availability = .unavailable(report(error))
            return
        }
        // Cut over: the old app is retired, so ACK the durable prefix and the Pendant stops re-sending it.
        let persistKnownDevice = transport is CoreBluetoothTransport
        let savedMode = persistKnownDevice ? Self.loadSavedRecordingMode(for: knownDevice) : nil
        let coordinator = DrainCoordinator(
            transport: transport, sink: store,
            deviceIDForPeripheral: { kind, peripheral in
                kind.deviceID(for: peripheral ?? Self.pairedPeripheral)
            },
            configuration: CaptureConfiguration(ackPolicy: .acknowledge),
            savedRecordingMode: savedMode,
            onRecordingModeChange: persistKnownDevice
                ? { mode in Self.saveRecordingMode(mode, for: Self.pairedPeripheral) }
                : nil,
            event: appEvent,
            onLiveAudioPage: { [heyLifeDetector, heyLifeLiveWords, pressAudio] page in
                heyLifeDetector.observe(page)
                heyLifeLiveWords.observe(
                    packets: page.packets, deviceTimeMillis: page.deviceTimeMillis, receivedAt: page.receivedAt,
                    pageIndex: page.pageIndex, boot: page.boot, uptimeMillis: page.uptimeMillis)
                pressAudio.observe(
                    packets: page.packets, deviceTimeMillis: page.deviceTimeMillis, receivedAt: page.receivedAt,
                    pageIndex: page.pageIndex, boot: page.boot, uptimeMillis: page.uptimeMillis,
                    didStopSession: page.didStopSession)
            })
        self.transport = transport
        self.sourceStore = store
        self.coordinator = coordinator
        omiUpdate.drain = coordinator
        freezeWatch = FreezeWatch.start { coordinator.lastBeat }
        availability = .running
        refreshPhoneFreeSpace()
        Task { await refreshArchive() }
        Task { await relearnBattery() }
        run = Task {
            await withDiscardingTaskGroup { group in
                group.addTask { await coordinator.run(knownDevice: knownDevice) }
                group.addTask {
                    for await press in coordinator.shortPresses {
                        await MainActor.run { self.onShortPress?(press) }
                    }
                }
                for await status in coordinator.statusUpdates {
                    self.receive(status, persistKnownDevice: persistKnownDevice)
                }
            }
        }
    }

    /// Called whenever a sync settles, so new audio is processed while the app is open, not only at the next launch.
    @ObservationIgnored var onAudioSaved: (() -> Void)?
    /// Called when a pendant finishes pairing so `OnboardingStore` clears `noPendant` and refreshes widgets/controls.
    @ObservationIgnored var onPendantPaired: (() -> Void)?
    /// Called when a pendant is forgotten so `OnboardingStore` transitions widgets/controls to `Undecided`.
    @ObservationIgnored var onPendantForgotten: (() -> Void)?
    /// Called on every accepted live short press so sync accelerates audio and submits the press immediately.
    @ObservationIgnored var onShortPress: ((PressEvent) -> Void)?
    /// Called when fresh recording-mode evidence arrives (`.paused` or `.recording`), resolving pending unknown presses.
    @ObservationIgnored var onRecordingModeEvidence: ((PressMode) -> Void)?
    /// Whether the pendant records, once it is known.
    var knownRecordingMode: PressMode? {
        switch status.recording {
        case .paused: .paused
        case .recording: .recording
        default: nil
        }
    }
    /// Asks the connected Limitless pendant a numbered status query right at a press to prove silence.
    func checkPressSilence() async -> UInt64? { await coordinator?.checkPressSilence() }
    /// What carries his live words stopped: the pendant's link dropped (`pendantDropped`), or the Omi's live audio
    /// ended on a link still up (`liveLost`). A "Hey Life" ask still listening then ends (`SpokenAsks.interrupted`).
    @ObservationIgnored var onLiveWordsLost: ((HeyLifeEnd) -> Void)?
    @ObservationIgnored let pressAudio = PressAudio()
    @ObservationIgnored let wakePresses = WakePresses(
        file: URL.applicationSupportDirectory.appending(path: "lifelog/wake-presses.plist"),
        onWriteError: { _ = report($0) })
    @ObservationIgnored var transcribesPresses = false {
        didSet { updatePressAudio() }
    }

    private func updatePressAudio() {
        let recording = if case .recording = status.recording { true } else { status.isOmiLive }
        pressAudio.setEnabled(transcribesPresses && recording && !omiUpdate.state.isRunning)
    }

    @ObservationIgnored let heyLifeDetector = HeyLifeDetector()
    @ObservationIgnored let heyLifeLiveWords = HeyLifeLiveWords(enabled: false)
    @ObservationIgnored var serverClient: (@Sendable () -> ServerClient?)?

    private func receive(_ new: CaptureStatus, persistKnownDevice: Bool) {
        // Runs for every page the Pendant seals while it hears sound. MetricKit measures the process over the
        // interval, so its CPU is an upper bound.
        mxSignpost(.begin, log: .work, name: "receive")
        defer { mxSignpost(.end, log: .work, name: "receive") }
        let old = status
        status = new
        omiUpdate.observe(new)
        if new.connection != old.connection {
            connectionSince = .now
            sendWantedLight()
            if case .ready = new.connection { catchUp = CatchUpProgress() }
        }
        if let lost = new.liveWordsLost(after: old) { onLiveWordsLost?(lost) }
        resetLiveWordsIfNeeded(old: old, new: new)
        updatePressAudio()
        if new.connection != old.connection || new.isOmiLive != old.isOmiLive {
            heyLifeDetector.setConnection(
                new.connection, kind: new.deviceKind, isOmiLive: new.isOmiLive, client: serverClient?())
        }
        if new.backlog != old.backlog {
            catchUp.observe(whatIsNotOnTheMac(backlog: new.backlog, uploads: nil, now: .now).pendantSeconds, at: .now)
        }
        // ponytail: the change is stored just after the status that confirms it, so this read can miss it; the next
        // report (every few seconds on screen) reads it again.
        if new.recording != old.recording {
            if let known = knownRecordingMode { onRecordingModeEvidence?(known) }
            if let sourceStore {
                Task {
                    do {
                        recordingChanges = try await sourceStore.recordingChanges(deviceID: Self.deviceID)
                    } catch {
                        recordingChanges = []
                    }
                }
            }
        }
        if isPairing || hasKnownPendant, !omiUpdate.holdsPairing,
            case .ready(let id) = new.connection,
            old.connection != new.connection || old.deviceKind != new.deviceKind || !hasKnownPendant
        {
            if persistKnownDevice {
                // The light sent last was another pendant's: this one gets Life's.
                if Self.pairedPeripheral != id { Settings.shared.lightBrightnessLevel = nil }
                self.rememberKnownDevice(id: id, kind: new.deviceKind)
                Self.stampPairedPeripheral()
            } else {
                #if DEBUG
                    Self.fakePairedKind = new.deviceKind
                    fakeKnownPeripheral = id
                #endif
            }
            if !hasKnownPendant {
                hasKnownPendant = true
                onPendantPaired?()
            }
        }
        // In steps, like the status screens read: a Pendant recording catches up every page or two.
        if case .caughtUp(let at) = new.sync,
            at.timeIntervalSince(lastCaughtUp ?? .distantPast) >= CaptureStatus.screenStep
        {
            lastCaughtUp = at
        }
        let settled = new.sync != old.sync && isSettled(new.sync)
        let background = UIApplication.shared.applicationState == .background
        if settled {
            refreshPhoneFreeSpace()
            onAudioSaved?()
            // Reports waiting for the server get another try once per sync, in the background too.
            health.flush()
            // The integrity alert's authority, in the background too: one cheap read.
            Task { await refreshPagesWaitingOnOwner() }
            // In a background wake nothing shows them: keep the wake short; `becameActive` refreshes both.
            if !background {
                Task {
                    await refreshIncidents()
                    await refreshArchive()
                }
            }
        }
        if background { logWake(new.saved, previous: old.saved, settled: settled) }
        if let stall = new.lastStall, stall != old.lastStall {
            appEvent(
                "capture.stalled",
                [
                    "silentS": "\(stall.value.silentSeconds)", "parkedIn": stall.value.parkedIn ?? "idle",
                    "writesInFlight": "\(stall.value.writesInFlight)",
                ])
        }
        recordBattery(new)
        notifier.update(new, phoneFreeBytes: phoneFreeBytes, pagesWaitingOnOwner: pagesWaitingOnOwner)
        reportHealth()
        snapshots.publish(new, isPaired: hasKnownPendant)
    }

    private func resetLiveWordsIfNeeded(old: CaptureStatus, new: CaptureStatus) {
        if new.connection != old.connection || new.deviceKind != old.deviceKind || new.isOmiLive != old.isOmiLive
            || omiUpdate.state.isRunning
        {
            pressAudio.setEnabled(false)
            heyLifeLiveWords.reset()
            return
        }
        guard new.recording != old.recording else { return }
        switch new.recording {
        case .paused, .pauseRequested, .failed: heyLifeLiveWords.reset()
        case .unknown, .recording, .resumeRequested: break
        }
    }

    /// Stores the battery level when it or what the Pendant was doing changed, then learns the drain again.
    private func recordBattery(_ status: CaptureStatus) {
        guard let sourceStore, let reading = status.batteryReading(at: .now)?.toStore(after: lastBatteryReading)
        else { return }
        lastBatteryReading = reading
        Task {
            try? await sourceStore.recordBatteryReading(reading, deviceID: Self.deviceID)
            await relearnBattery()
        }
    }

    /// ponytail: re-reads up to eight weeks of readings on every change of level (a few hundred a day); keep running
    /// sums if it ever shows up.
    private func relearnBattery() async {
        guard let sourceStore else { return }
        let now = Date.now
        let readings = try? await sourceStore.batteryReadings(
            deviceID: Self.deviceID, since: now.addingTimeInterval(-BatteryLife.window))
        batteryLife = BatteryLife(readings: readings ?? [], now: now)
    }

    /// A heartbeat to the server when one is due: every 6 h at most, or a notable event (`HeartbeatSchedule`).
    func reportHealth() {
        guard isLive else { return }
        health.update(
            status, connectionSince: connectionSince, lastContact: status.lastContact ?? previousContact,
            phoneFreeBytes: phoneFreeBytes, wakeLog: wakeLog, isLinked: hasKnownPendant)
    }

    /// Sends one heartbeat immediately right after pairing, so the server records this phone's id and linked state.
    func reportHealthNow() {
        guard isLive else { return }
        health.sendNow(
            status, connectionSince: connectionSince, lastContact: status.lastContact ?? previousContact,
            phoneFreeBytes: phoneFreeBytes, wakeLog: wakeLog, isLinked: hasKnownPendant, reason: .periodic)
    }

    /// Written when a wake opens and whenever a sync settles in it, so a wake cut short by suspension still shows.
    private func logWake(_ saved: SavedPages, previous: SavedPages, settled: Bool) {
        let opened = wakeLog.record(saved: saved, previous: previous, at: .now)
        guard opened || settled, let data = try? JSONEncoder().encode(wakeLog) else { return }
        try? data.write(to: wakeLogURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private func isSettled(_ sync: DrainPhase) -> Bool {
        switch sync {
        case .caughtUp, .failed: true
        default: false
        }
    }

    /// Reads whether a page waits on the owner; with none, drops the held pages drains met from the status.
    func refreshPagesWaitingOnOwner() async {
        guard let sourceStore else { return }
        let waiting: Bool
        do { waiting = try await sourceStore.hasPagesWaitingOnOwner() } catch {
            _ = report(error)
            return
        }
        pagesWaitingOnOwner = waiting
        if !waiting { await coordinator?.clearPageIncidents() }
        notifier.update(status, phoneFreeBytes: phoneFreeBytes, pagesWaitingOnOwner: waiting)
    }

    func refreshIncidents() async {
        guard let sourceStore else { return }
        let incidents: [StorageIncident]
        do {
            incidents = try await sourceStore.incidents()
        } catch {
            incidents = []
        }
        let rawOpen = incidents.filter { $0.resolution == nil }
        // Auto-settle non-actionable flash artifacts in the background so they never nag the owner or block ACK.
        var autoResolved = false
        for incident in rawOpen {
            switch incident.kind {
            case .replayConflict:
                do {
                    try await sourceStore.resolveIncident(incident.id, keeping: .storedCopy)
                    autoResolved = true
                } catch {
                    // Non-fatal: retried on the next incident refresh.
                }
            case .unreadablePage, .undecodablePage:
                do {
                    try await sourceStore.resolveIncident(incident.id, keeping: .gap)
                    autoResolved = true
                } catch {
                    // Non-fatal: retried on the next incident refresh.
                }
            case .encryptedAudio, .checksumMismatch:
                break
            }
        }
        if autoResolved { await refreshPagesWaitingOnOwner() }
        // Only surface actionable incidents (encrypted audio) in the Pendant UI.
        let open = rawOpen.filter { $0.kind == .encryptedAudio }
        var times: [Int64: Date] = [:]
        for incident in open { times[incident.id] = await audioTime(near: incident.key, in: sourceStore) }
        incidentAudioTimes = times
        openIncidents = open
    }

    /// The Pendant's timestamp of the page itself or a neighbour: a lost page carries none of its own.
    private func audioTime(near key: PageKey, in store: SourceStore) async -> Date? {
        let plausible: Int64 = 1_577_836_800_000  // 2020-01-01, as `SessionStats`
        for index in [key.index, key.index + 1] + (key.index > 0 ? [key.index - 1] : []) {
            guard let page = (try? await store.page(PageKey(deviceID: key.deviceID, index: index))) ?? nil,
                page.deviceTimeMillis > plausible
            else { continue }
            return Date(timeIntervalSince1970: Double(page.deviceTimeMillis) / 1000)
        }
        return nil
    }

    /// At most once a minute: the query is about 56 ms of the phone's CPU, and syncs settle every 1.5 s in talk. Only
    /// the low-space alert (under 1 GB) reads it, and in a minute the app writes well under 100 MB. A full disk never
    /// loses audio either way: a page that can't be written isn't durable, so it isn't ACKed and stays on the Pendant.
    func refreshPhoneFreeSpace() {
        guard let sourceStore, Date.now.timeIntervalSince(freeSpaceReadAt) >= 60 else { return }
        freeSpaceReadAt = .now
        Task(priority: .utility) { [weak self] in
            let free = await Self.readAvailableCapacity(from: sourceStore)
            self?.phoneFreeBytes = free
        }
    }

    /// Runs the volume-capacity stat off the main actor without `Task.detached`.
    @concurrent nonisolated private static func readAvailableCapacity(from sourceStore: SourceStore) async -> Int64? {
        do {
            return try sourceStore.availableCapacity()
        } catch {
            return nil
        }
    }

    func refreshArchive() async {
        guard let sourceStore else { return }
        archive = try? await sourceStore.archiveSummary()
    }

    #if DEBUG
        private(set) var scenario: FakeScenario?
        @ObservationIgnored private(set) var fake: FakePendantTransport?
        @ObservationIgnored var fakeKnownPeripheral: UUID?
        static var fakePairedKind: DeviceKind?

        /// Previews: nothing live. `scenario` boots a simulated Pendant with a throwaway source store.
        static func preview(_ scenario: FakeScenario? = nil) -> CaptureStore {
            let store = CaptureStore(live: false)
            if let scenario { store.use(scenario) }
            return store
        }

        /// Swaps in a fresh simulated Pendant with its own throwaway source store.
        func use(_ scenario: FakeScenario) {
            pressAudio.setEnabled(false)
            heyLifeLiveWords.reset()
            run?.cancel()
            self.scenario = scenario
            status = CaptureStatus()
            hasKnownPendant = scenario.isSetUp
            fakeKnownPeripheral = nil
            Self.fakePairedKind = nil
            Task {
                let (transport, id) = await scenario.makeTransport()
                fake = transport as? FakePendantTransport
                if let omi = transport as? FakeOmiTransport, let version = omiUpdate.imageVersion {
                    omiUpdate.makeUpload = { _, _ in
                        FakeOmiUpload(omi: omi, version: version, outcome: FakeScenario.uploadOutcome)
                    }
                }
                let directory = URL.temporaryDirectory.appending(path: "fake-\(UUID())", directoryHint: .isDirectory)
                if scenario.isSetUp {
                    fakeKnownPeripheral = id
                    Self.fakePairedKind = transport is FakeOmiTransport ? .omi : .limitless
                }
                // Like a relaunch with a paired Pendant: a pending connect to it, not a scan.
                boot(transport, directory: directory, knownDevice: scenario.isSetUp ? id : nil)
            }
        }
    #endif
}
