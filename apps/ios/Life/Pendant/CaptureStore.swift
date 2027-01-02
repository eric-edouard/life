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
/// `AppDelegate`).
@Observable
final class CaptureStore {
    enum Availability: Equatable {
        case starting
        case running
        /// The source store would not open (for example written by a newer app). Capture stays off rather than
        /// start an empty archive.
        case unavailable(String)
    }

    /// Everything the Pendant reports, changing on every notification of a sync. Diagnostics reads it; screens read
    /// `shown`.
    private(set) var status = CaptureStatus() {
        didSet { shown = status.forScreen(previous: shown) }
    }
    /// `status` as screens show it (`CaptureStatus.forScreen`): unchanged while a sync only adds pages, so the Pendant
    /// screen redraws when something it shows changes, not once per page.
    private(set) var shown = CaptureStatus() {
        didSet {
            let isNow = if case .recording = shown.recording { true } else { false }
            if isRecording != isNow { isRecording = isNow }
            let connectedNow: Bool =
                switch shown.connection {
                case .ready, .resting: true
                default: false
                }
            if isConnectedHere != connectedNow {
                isConnectedHere = connectedNow
                // Record a disconnect only while a pendant is still known here (forgetting sets hasKnownPendant = false first).
                if connectedNow || hasKnownPendant { onLocalConnectionChange?(connectedNow) }
            }
        }
    }
    /// Whether the Pendant is recording, on its own: `shown` changes about once a second while it records, and
    /// `RootView` reading it there redrew the whole app each time.
    private(set) var isRecording = false
    /// Called on each transition into or out of local connection so the last-connected-here instant is kept fresh.
    @ObservationIgnored var onLocalConnectionChange: ((Bool) -> Void)?
    /// Whether a pendant is connected here (including an Omi resting between syncs).
    private(set) var isConnectedHere = false
    private(set) var availability = Availability.starting
    /// When `status.connection` last changed, so a long scan or reconnect can be told from a short one.
    private(set) var connectionSince = Date.now
    /// The catch-up from the Pendant since it last connected: what was left first and the pace since
    /// (`CatchUpProgress`). Starts over on each connection.
    private(set) var catchUp = CatchUpProgress()
    /// The last time a sync finished with nothing left on the Pendant to save.
    private(set) var lastCaughtUp: Date?
    /// Where a tapped notification leads: `RootView` opens it and clears this.
    var routeToOpen: NotificationRoute?
    /// How many pushes of Life's cards came while the app was in front: `RootView` reads the thread again on each.
    private(set) var cardPushes = 0
    /// Free space on the archive's volume, refreshed when a sync settles and when the app comes forward, at most once a
    /// minute (`refreshPhoneFreeSpace`).
    private(set) var phoneFreeBytes: Int64?
    @ObservationIgnored private var freeSpaceReadAt = Date.distantPast
    /// What the raw archive occupies and how far it reaches, refreshed with the free space.
    private(set) var archive: ArchiveSummary?
    /// The newest saved audio, by the Pendant's clock.
    var lastSavedCapture: Date? {
        archive?.newestDeviceTimeMillis.map {
            Date(timeIntervalSince1970: Double($0) / 1000)
        }
    }
    private(set) var hasKnownPendant = {
        dropAnotherPhonesPendant()
        return UserDefaults.standard.string(forKey: knownDeviceKey) != nil
    }()
    /// Source-store incidents still open (replay conflicts, rotted bytes, held pages). A conflict or rotted
    /// bytes hold the ACK at its index until resolved; refreshed when a sync settles.
    private(set) var openIncidents: [StorageIncident] = []
    /// Roughly when each open incident's audio was recorded, by the Pendant's clock, so the owner reads a time
    /// rather than a page number.
    private(set) var incidentAudioTimes: [Int64: Date] = [:]
    /// Background wakes and what each saved, for the hardware test. Counts and times only, kept on the phone in
    /// `wakeLogURL` (Library/Application Support/lifelog/background-wakes.json in the app container).
    private(set) var wakeLog = WakeLog()
    /// Recording pauses and resumes the Pendant confirmed, as stored, for `CaptureStatus.recordingSince`.
    private(set) var recordingChanges: [RecordingChange] = []
    /// How fast the Pendant's battery drains recording and paused, learned from its readings.
    private(set) var batteryLife = BatteryLife()

    /// Last contact before this launch, so a Pendant out of range at launch can say when it was last seen.
    @ObservationIgnored private let previousContact = PendantSnapshot.load()?.lastContact
    @ObservationIgnored let notifier = IncidentNotifier()
    /// Updates an Omi to the firmware the app carries; it holds this store's drain while it runs.
    @ObservationIgnored let omiUpdate = OmiFirmwareUpdater.live()
    @ObservationIgnored private let health = HealthReporter()
    @ObservationIgnored private let snapshots: SnapshotPublisher
    var watchRelay: WatchRelay { snapshots.watch }
    /// Whether this store may use the radio at all: a preview or a test says no.
    @ObservationIgnored private let isLive: Bool
    @ObservationIgnored private let root: URL
    @ObservationIgnored private var transport: (any PendantTransport)?
    @ObservationIgnored private var coordinator: DrainCoordinator?
    /// Whether a conflicting or held page waits on the owner, as the store last said; `nil` before it was read.
    @ObservationIgnored private var pagesWaitingOnOwner: Bool?
    @ObservationIgnored private(set) var sourceStore: SourceStore?
    @ObservationIgnored private var run: Task<Void, Never>?
    /// Crashes the app if the capture freezes (`FreezeWatch`); held for as long as the capture runs.
    @ObservationIgnored private var freezeWatch: (any DispatchSourceTimer)?
    /// The last battery reading stored this launch.
    @ObservationIgnored private var lastBatteryReading: BatteryReading?
    @ObservationIgnored let wakeLogURL: URL

    nonisolated private static let knownDeviceKey = "pendantPeripheral"
    private static let knownKindKey = "pendantKind"
    private static let lastDeviceIDKey = "lastPendantDeviceID"
    nonisolated private static let savedRecordingModeKey = "pendantRecordingMode"
    /// The same stamp in the settings, which a backup or a transfer carries to a new iPhone, and in the Keychain's
    /// this-device-only items, which stay (`PendantStamp`).
    private static let stampKey = "pendantPhoneStamp"

    /// A pendant another iPhone paired, restored here with its settings: its Bluetooth id means nothing on this phone.
    /// Its source id is kept, so a backup it left still uploads.
    private static func dropAnotherPhonesPendant() {
        let defaults = UserDefaults.standard
        guard pairedPeripheral != nil, let saved = defaults.string(forKey: stampKey),
            PendantStamp.isFromAnotherPhone(saved: saved, here: Keychain.app.lookUp(stampKey))
        else { return }
        forgetPairedPeripheral()
    }

    private static func forgetPairedPeripheral() {
        if pairedPeripheral != nil { UserDefaults.standard.set(deviceID, forKey: lastDeviceIDKey) }
        UserDefaults.standard.removeObject(forKey: knownDeviceKey)
        UserDefaults.standard.removeObject(forKey: savedRecordingModeKey)
        UserDefaults.standard.removeObject(forKey: stampKey)
    }

    /// Marks the pendant just connected as this phone's.
    private static func stampPairedPeripheral() {
        guard UserDefaults.standard.string(forKey: stampKey) == nil else { return }
        guard let stamp = phoneStamp() else { return }
        UserDefaults.standard.set(stamp, forKey: stampKey)
    }

    /// This phone's own stamp, made the first time; nil while the Keychain can't be read.
    static func phoneStamp() -> String? {
        if case .missing = Keychain.app.lookUp(stampKey) { Keychain.app.add(UUID().uuidString, account: stampKey) }
        guard case .found(let stamp) = Keychain.app.lookUp(stampKey) else { return nil }
        return stamp
    }

    private struct SavedRecordingMode: Codable {
        let peripheral: UUID
        let mode: Observed<Bool>
    }

    private static func loadSavedRecordingMode(for peripheral: UUID?) -> Observed<Bool>? {
        guard let peripheral, let stored = UserDefaults.standard.data(forKey: savedRecordingModeKey) else { return nil }
        do {
            let saved = try JSONDecoder().decode(SavedRecordingMode.self, from: stored)
            return saved.peripheral == peripheral ? saved.mode : nil
        } catch {
            _ = report(error)
            return nil
        }
    }

    private static func saveRecordingMode(_ mode: Observed<Bool>?, for peripheral: UUID?) {
        guard let peripheral, let mode else {
            UserDefaults.standard.removeObject(forKey: savedRecordingModeKey)
            return
        }
        do {
            let data = try JSONEncoder().encode(SavedRecordingMode(peripheral: peripheral, mode: mode))
            UserDefaults.standard.set(data, forKey: savedRecordingModeKey)
        } catch { _ = report(error) }
    }
    /// The paired pendant's kind, kept with it: known before it connects.
    /// The storage slot defaults to Limitless. Guidance must never infer a device from that default.
    var guidanceKind: DeviceKind? {
        #if DEBUG
            if scenario != nil {
                if hasKnownPendant { return Self.fakePairedKind }
                if case .ready = shown.connection { return shown.deviceKind }
                if case .busyElsewhere = shown.connection { return shown.deviceKind }
                return nil
            }
        #endif
        guard hasKnownPendant else {
            if case .ready = shown.connection { return shown.deviceKind }
            if case .busyElsewhere = shown.connection { return shown.deviceKind }
            return nil
        }
        return UserDefaults.standard.string(forKey: Self.knownKindKey).flatMap(DeviceKind.init(rawValue:))
    }

    static var pairedKind: DeviceKind {
        #if DEBUG
            if FakeScenario.selected != nil, let fakePairedKind { return fakePairedKind }
        #endif
        return UserDefaults.standard.string(forKey: knownKindKey).flatMap(DeviceKind.init(rawValue:)) ?? .limitless
    }
    nonisolated static var pairedPeripheral: UUID? {
        #if DEBUG
            if UserDefaults.standard.string(forKey: "fakePendant") != nil { return nil }
        #endif
        return UserDefaults.standard.string(forKey: knownDeviceKey).flatMap(UUID.init)
    }
    /// The paired pendant's slot in the source store, scoped to its kind and Bluetooth peripheral so two iPhones (or a
    /// replacement pendant) never collide on one source. Receipts inside it are scoped to a flash life keyed by the
    /// Pendant's serial and flash generation (`SourceStore.flashLife`).
    static var deviceID: String { pairedKind.deviceID(for: pairedPeripheral) }
    /// The last paired pendant's source id, kept across Forget so raw backups keep uploading under it.
    static var lastDeviceID: String? { UserDefaults.standard.string(forKey: lastDeviceIDKey) }
    /// Raw audio is never excluded from backups.
    private static let protection = FileProtectionType.completeUntilFirstUserAuthentication

    /// Previews pass `live: false`: no Bluetooth, and the wake log isn't read.
    init(live: Bool = true) {
        snapshots = SnapshotPublisher()
        isLive = live && PhoneServices.permissions.contains(.bluetooth)
        let support = URL.applicationSupportDirectory.appending(path: "lifelog", directoryHint: .isDirectory)
        root = support
        wakeLogURL = support.appending(path: "background-wakes.json")
        guard isLive else { return }
        do {
            let data = try Data(contentsOf: wakeLogURL)
            wakeLog = try JSONDecoder.json().decode(WakeLog.self, from: data)
        } catch {
            // No wake log yet or unreadable; start with empty wake log.
        }
        #if DEBUG
            if FakeScenario.selected != nil { return }
        #endif
        let pendantState = PendantState(
            hasKnownPendant: UserDefaults.standard.string(forKey: Self.knownDeviceKey) != nil,
            hasNoPendant: Onboarding.read(.standard).hasNoPendant)
        // Do not instantiate CoreBluetooth, DrainCoordinator, or FreezeWatch on launch when No pendant is selected,
        // even if Bluetooth was previously authorized.
        guard pendantState != .absent, CBManager.authorization != .notDetermined else { return }
        // The real radio builds its Bluetooth central in its init, here in `AppDelegate.init`, so a background relaunch
        // finds the central with its restore identifier during launch. The store and the drain start in `start()`.
        transport = CoreBluetoothTransport(restoreIdentifier: "pendant")
    }

    func connectNotifications() {
        notifier.open = { [weak self] in self?.routeToOpen = $0 }
        notifier.cardArrived = { [weak self] in self?.cardPushes += 1 }
    }

    /// Starts capture. Call once at launch, in the foreground or a background relaunch. Health reports go to the server
    /// `client` gives when each is sent (`SyncStore.client`).
    func start(client: @escaping @Sendable () -> ServerClient?) {
        guard isLive else { return }
        serverClient = client
        notifier.hasPendant = { [weak self] in self?.hasKnownPendant == true }
        // Pause or Resume on the Watch, through the same request as Shortcuts: pending until the Pendant confirms.
        snapshots.watch.setRecording = { [weak self] recording in
            let intent: RecordingIntent = recording ? .resume : .pause
            guard let self else { return GlanceCopy.lifeIsnTReadyYet }
            let outcome = await request(intent)
            switch outcome {
            case .confirmed, .pending: return nil
            case .failed, .notConnected: return outcome.sentence(for: intent)
            }
        }
        // Notification permission is asked on the Pendant screen, after it says what alerts are for.
        #if DEBUG
            if let scenario = FakeScenario.selected {
                use(scenario)
                return
            }
        #endif
        health.start(client: client)
        startTransport()
        openExistingSourceStoreIfNeeded()
    }

    /// iOS asks for Bluetooth when the central is built, so it is built at his Allow (the onboarding) or at launch once
    /// he answered; a background relaunch needs it only after a pendant was paired, which needs his yes first.
    func askBluetooth() async {
        guard isLive, transport == nil else { return }
        #if DEBUG
            if FakeScenario.selected != nil { return }
        #endif
        transport = CoreBluetoothTransport(restoreIdentifier: "pendant")
        startTransport()
        // The system asks as the central starts: wait for its answer, as an Allow does for location.
        for _ in 0..<200 where CBManager.authorization == .notDetermined {
            do {
                try await Task.sleep(for: .milliseconds(300))
            } catch {
                break
            }
        }
    }

    /// The drain over the central the radio gave, from the devices it already knows.
    private func startTransport() {
        guard let transport else { return }
        let known = UserDefaults.standard.string(forKey: Self.knownDeviceKey).flatMap(UUID.init)
        boot(transport, directory: root.appending(path: "source", directoryHint: .isDirectory), knownDevice: known)
    }

    /// Opens an existing source store without starting Bluetooth so recordings left by a forgotten pendant still upload
    /// after a relaunch (even when "I don't use one" was tapped or Bluetooth is not determined).
    private func openExistingSourceStoreIfNeeded() {
        guard sourceStore == nil else { return }
        let directory = root.appending(path: "source", directoryHint: .isDirectory)
        do {
            sourceStore = try SourceStore.openExisting(in: directory, fileProtection: Self.protection)
        } catch {
            availability = .unavailable(report(error))
        }
    }

    // MARK: Intents

    /// Asks the Pendant to pause. The outcome shows in `status.recording`: pending, then confirmed or failed.
    func pause() async {
        pressAudio.setEnabled(false)
        heyLifeLiveWords.reset()
        await send(.pause)
    }
    func resume() async { await send(.resume) }

    enum RequestOutcome {
        /// The Pendant reported the asked-for state.
        case confirmed
        /// Sent; no confirmation yet.
        case pending
        case failed(RecordingFailure)
        /// No link to the Pendant, so nothing was sent; why, where the iPhone knows (`phoneSideReason`).
        case notConnected(reason: String?)
    }

    /// For Shortcuts and the control, which may have just launched the app: waits a little for the link, asks, and
    /// waits a little for the Pendant to confirm. Never reports more than the Pendant confirmed.
    func request(_ intent: RecordingIntent) async -> RequestOutcome {
        guard await waitForLink() else { return .notConnected(reason: phoneSideReason) }
        let asked = Date.now
        await send(intent)
        // The status arrives a moment after the request, so a failure counts only if it came after this one.
        func outcome() -> RequestOutcome {
            switch (status.recording, intent) {
            case (.paused, .pause), (.recording, .resume): .confirmed
            case (.failed(let failure, let at), _) where !(at < asked): .failed(failure)
            default: .pending
            }
        }
        _ = await wait(upTo: .seconds(6)) {
            if case .pending = outcome() { false } else { true }
        }
        return outcome()
    }

    /// The iPhone's own known reason for not reaching a pendant now; nil: none known.
    var phoneSideReason: String? {
        CaptureCondition.evaluate(status, context: context, now: .now).first?.phoneSideReason
    }

    /// A launch already reconnects to the known Pendant, and a sync to an Omi resting between drains; this waits a
    /// little for the link to be ready.
    func waitForLink(upTo limit: Duration = .seconds(10)) async -> Bool {
        // A resting Omi is reachable: it wakes for a sync and goes back to rest, so it is never `.ready` for long.
        if case .resting = status.connection {
            await syncNow()
            return true
        }
        return await wait(upTo: limit) {
            if case .ready = self.status.connection { true } else { false }
        }
    }

    private func send(_ intent: RecordingIntent) async {
        notifier.appRequested(intent)
        switch intent {
        case .pause: await coordinator?.requestPause()
        case .resume: await coordinator?.requestResume()
        }
    }

    /// ponytail: polls; fine for a few seconds inside an intent.
    private func wait(upTo limit: Duration, until done: () -> Bool) async -> Bool {
        let deadline = ContinuousClock.now.advanced(by: limit)
        while !done() {
            guard ContinuousClock.now < deadline else { return false }
            do {
                try await Task.sleep(for: .milliseconds(250))
            } catch {
                return false
            }
        }
        return true
    }
    func syncNow() async { await coordinator?.syncNow() }

    func beginExercise(_ exercise: VoiceExercise) async -> Bool {
        pressAudio.setEnabled(false)
        heyLifeLiveWords.reset()
        return await coordinator?.beginExercise(exercise) == true
    }
    /// While the app is in the foreground: a fallback cycle every few minutes. Returns when the calling task is
    /// cancelled. Background sync never relies on it: it follows the Pendant's own events.
    func resyncWhileActive() async { await coordinator?.resyncWhileActive() }
    /// While the Pendant screen is open: new pages as they seal and a status every 5 s, so what it shows (recording,
    /// sound) stays current. Returns when the calling task is cancelled.
    func watchLive() async { await coordinator?.watchLive() }
    /// Owner retry after "busy elsewhere" or a pairing problem.
    func reconnect() async { await coordinator?.reconnect() }

    /// The paired pendant's Bluetooth identifier, kept from before this launch.
    var knownPeripheral: UUID? {
        #if DEBUG
            if scenario != nil { return fakeKnownPeripheral }
        #endif
        return UserDefaults.standard.string(forKey: Self.knownDeviceKey).flatMap(UUID.init)
    }

    /// Starts Bluetooth discovery to pair a pendant: asks iOS for Bluetooth if skipped earlier, then scans.
    /// Shared by onboarding and the later "Pair a pendant" sheet so both take the exact same Bluetooth path.
    /// Scan only the selected model (nil: any). Check firmware before the first sync.
    func discoverPendant(
        kind: DeviceKind? = nil, skippingTried: Bool = false, retrying id: UUID? = nil, beforeScan: () -> Void = {}
    ) async {
        guard isLive, !omiUpdate.holdsPairing else { return }
        pressAudio.setEnabled(false)
        heyLifeLiveWords.reset()
        isPairing = true
        await askBluetooth()
        guard isPairing, !Task.isCancelled, !omiUpdate.holdsPairing else { return }
        if !hasKnownPendant, id == nil, status.connection.peripheral == nil || skippingTried {
            await omiUpdate.checkAtSetup(linksUp: status.linksUp)
        }
        guard isPairing, !Task.isCancelled else { return }
        beforeScan()
        if skippingTried {
            guard canRefusePendant else { return }
            await coordinator?.forget(scanning: kind)
        } else if let id {
            await coordinator?.reconnect(retrying: id)
        } else {
            await coordinator?.pair(scanning: kind)
        }
    }
    private var isPairing = false
    /// Whether the one found may be somebody else's: never the pendant this phone remembers.
    var canRefusePendant: Bool {
        !hasKnownPendant || (status.foundPendant != nil && status.foundPendant != knownPeripheral)
    }

    func leavePairing() {
        guard isPairing, !omiUpdate.state.isRunning else { return }
        isPairing = false
        let remembered = hasKnownPendant ? knownPeripheral : nil
        Task {
            await coordinator?.cancelPairing(returningTo: remembered)
            if !isPairing { omiUpdate.leaveSetup() }
        }
    }

    /// His pick among several pendants heard while pairing (`ConnectionState.choosing`).
    func choosePendant(_ id: UUID) async {
        pressAudio.setEnabled(false)
        heyLifeLiveWords.reset()
        await coordinator?.choose(id)
    }

    enum ReplaceOutcome: Equatable {
        case replaced
        /// Something is not on the Mac yet and the Pendant is in reach: sync again before replacing.
        case refused(NotOnTheMac)
        /// Something is not on the Mac and the Pendant cannot be reached: only an explicit `anyway` replaces it.
        case unreachable(NotOnTheMac)
    }

    /// The owner replaces the Pendant. Drains it first, for up to a minute, then replaces only when everything is on
    /// the Mac (`held` reads the uploader too); a lost Pendant can still be replaced `anyway`. Replacing forgets the
    /// Pendant on this phone only: never its own pairing or its audio.
    func replacePendant(anyway: Bool = false, held: () -> NotOnTheMac) async -> ReplaceOutcome {
        let isReachable = await waitForLink()
        if isReachable && !anyway {
            Task { await syncNow() }
            _ = await wait(upTo: .seconds(60)) { held().isEmpty }
        }
        let left = held()
        if !anyway && !left.isEmpty { return isReachable ? .refused(left) : .unreachable(left) }
        await forgetPendant()
        return .replaced
    }

    /// Forgets the pendant on this phone at once (Replace's "Replace now"): never its own pairing or its audio.
    func forgetPendant() async {
        guard isLive else { return }
        pressAudio.setEnabled(false)
        heyLifeLiveWords.reset()
        do { try wakePresses.clear() } catch { _ = report(error) }
        // Forget first: a buffered `.ready(old)` must not save the old pendant again. The kind stays until a pendant of
        // another model actually pairs (its slot moves then, not now).
        isPairing = true
        await omiUpdate.checkAtSetup(linksUp: status.linksUp)
        await coordinator?.forget()
        Self.forgetPairedPeripheral()
        hasKnownPendant = false
        // Clear last-known recording state and emit a fresh heartbeat immediately so the server exits Paired.
        status.lastKnownRecording = nil
        status.recording = .unknown
        // Only what was the old pendant's: Bluetooth being off is why none is found, and nothing would say it again.
        if status.connection.peripheral != nil { status.connection = .idle }
        status.batteryPercent = nil
        status.charging = nil
        status.storage = nil
        status.backlog = nil
        status.lastContact = nil
        // The light sent last was the old Pendant's: the next one gets Life's when it connects.
        Settings.shared.lightBrightnessLevel = nil
        health.sendNow(
            status, connectionSince: .now, lastContact: nil, phoneFreeBytes: phoneFreeBytes, wakeLog: wakeLog,
            isLinked: false)
        snapshots.publish(status, isPaired: false)
        onPendantForgotten?()
        onAudioSaved?()
    }

    /// The light Life holds for him (`phone.pendantLight`): sent while the Pendant is connected, else when it next
    /// connects, unless it is the level sent last.
    var wantedLight: LightBrightness? {
        didSet { sendWantedLight() }
    }

    // A settings sync or reconnect can send the stored level. Neither is a request to test the LED.
    private func sendWantedLight() {
        guard let wanted = wantedLight, wanted.rawValue != Settings.shared.lightBrightnessLevel,
            case .ready = status.connection
        else { return }
        Task {
            guard await coordinator?.setLightBrightness(wanted) == true, wantedLight == wanted else { return }
            Settings.shared.lightBrightnessLevel = wanted.rawValue
        }
    }

    /// The owner's decision on the incidents one card shows, applied to each. Never called automatically.
    func resolve(_ incidents: [StorageIncident], keeping resolution: IncidentResolution) async throws {
        for incident in incidents { try await sourceStore?.resolveIncident(incident.id, keeping: resolution) }
        await refreshIncidents()
        await refreshPagesWaitingOnOwner()
        await syncNow()
    }

    /// The app came forward: catch up now instead of waiting for the next cycle.
    func becameActive() async {
        guard isLive else { return }
        #if DEBUG
            let isSimulated = scenario != nil
        #else
            let isSimulated = false
        #endif
        if isLive, !isSimulated, CBManager.authorization != .allowedAlways {
            pressAudio.setEnabled(false)
            heyLifeLiveWords.reset()
        }
        refreshPhoneFreeSpace()
        await refreshArchive()
        await refreshIncidents()
        await refreshPagesWaitingOnOwner()
        reportHealth()
        health.flush()
        // The Watch drops a glance sent before its session was up: send the current one again.
        snapshots.publish(status, isPaired: hasKnownPendant)
        await coordinator?.syncIfDue()
    }

    func freshness(of observedAt: Date?, now: Date = .now) -> EvidenceFreshness {
        EvidenceFreshness(observedAt: observedAt, now: now)
    }

    /// Screen Time or a profile blocks Bluetooth: Life's page in iOS Settings can't allow it.
    var isBluetoothRestricted: Bool { context.bluetoothPermission == .restricted }

    /// The facts beside the Pendant's status that decide what the owner is told (`CaptureCondition`).
    var context: CaptureContext {
        let archiveError: String? =
            if case .unavailable(let error) = availability { error } else { nil }
        let permission: CaptureContext.BluetoothPermission =
            switch CBManager.authorization {
            case .notDetermined: .notDetermined
            case .denied: .denied
            case .restricted: .restricted
            default: .allowed
            }
        return CaptureContext(
            archiveError: archiveError, protectedDataAvailable: UIApplication.shared.isProtectedDataAvailable,
            hasKnownPendant: hasKnownPendant, bluetoothPermission: permission, connectionSince: connectionSince,
            phoneFreeBytes: phoneFreeBytes, lastContact: previousContact)
    }

    // MARK: Wiring

    private func boot(_ transport: any PendantTransport, directory: URL, knownDevice: UUID?) {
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
    @ObservationIgnored private var serverClient: (@Sendable () -> ServerClient?)?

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
                UserDefaults.standard.set(id.uuidString, forKey: Self.knownDeviceKey)
                UserDefaults.standard.set(new.deviceKind?.rawValue, forKey: Self.knownKindKey)
                UserDefaults.standard.set(
                    (new.deviceKind ?? Self.pairedKind).deviceID(for: id), forKey: Self.lastDeviceIDKey)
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
    private func reportHealth() {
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
    private func refreshPagesWaitingOnOwner() async {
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

    private func refreshIncidents() async {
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
    private func refreshPhoneFreeSpace() {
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

    private func refreshArchive() async {
        guard let sourceStore else { return }
        archive = try? await sourceStore.archiveSummary()
    }

    #if DEBUG
        private(set) var scenario: FakeScenario?
        @ObservationIgnored private(set) var fake: FakePendantTransport?
        @ObservationIgnored private var fakeKnownPeripheral: UUID?
        private static var fakePairedKind: DeviceKind?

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
