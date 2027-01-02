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
    var status = CaptureStatus() {
        didSet {
            shown = status.forScreen(previous: shown)
            let full = CaptureCondition.isConnectedAndFull(status)
            if hasFullStorageWhileConnected != full { hasFullStorageWhileConnected = full }
        }
    }
    private(set) var hasFullStorageWhileConnected = false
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
    var availability = Availability.starting
    /// When `status.connection` last changed, so a long scan or reconnect can be told from a short one.
    var connectionSince = Date.now
    /// The catch-up from the Pendant since it last connected: what was left first and the pace since
    /// (`CatchUpProgress`). Starts over on each connection.
    var catchUp = CatchUpProgress()
    /// The last time a sync finished with nothing left on the Pendant to save.
    var lastCaughtUp: Date?
    /// Where a tapped notification leads: `RootView` opens it and clears this.
    var routeToOpen: NotificationRoute?
    /// How many pushes of Life's cards came while the app was in front: `RootView` reads the thread again on each.
    private(set) var cardPushes = 0
    /// Free space on the archive's volume, refreshed when a sync settles and when the app comes forward, at most once a
    /// minute (`refreshPhoneFreeSpace`).
    var phoneFreeBytes: Int64?
    @ObservationIgnored var freeSpaceReadAt = Date.distantPast
    /// What the raw archive occupies and how far it reaches, refreshed with the free space.
    var archive: ArchiveSummary?
    /// The newest saved audio, by the Pendant's clock.
    var lastSavedCapture: Date? {
        archive?.newestDeviceTimeMillis.map {
            Date(timeIntervalSince1970: Double($0) / 1000)
        }
    }
    var hasKnownPendant = {
        reconcileRememberedPendant()
        return UserDefaults.standard.string(forKey: knownDeviceKey) != nil
    }()
    /// Source-store incidents still open (replay conflicts, rotted bytes, held pages). A conflict or rotted
    /// bytes hold the ACK at its index until resolved; refreshed when a sync settles.
    var openIncidents: [StorageIncident] = []
    /// Roughly when each open incident's audio was recorded, by the Pendant's clock, so the owner reads a time
    /// rather than a page number.
    var incidentAudioTimes: [Int64: Date] = [:]
    /// Background wakes and what each saved, for the hardware test. Counts and times only, kept on the phone in
    /// `wakeLogURL` (Library/Application Support/lifelog/background-wakes.json in the app container).
    var wakeLog = WakeLog()
    /// Recording pauses and resumes the Pendant confirmed, as stored, for `CaptureStatus.recordingSince`.
    var recordingChanges: [RecordingChange] = []
    /// How fast the Pendant's battery drains recording and paused, learned from its readings.
    var batteryLife = BatteryLife()

    /// Last contact before this launch, so a Pendant out of range at launch can say when it was last seen.
    @ObservationIgnored let previousContact = PendantSnapshot.load()?.lastContact
    @ObservationIgnored let notifier = IncidentNotifier()
    /// Updates an Omi to the firmware the app carries; it holds this store's drain while it runs.
    @ObservationIgnored let omiUpdate = OmiFirmwareUpdater.live()
    @ObservationIgnored let health = HealthReporter()
    @ObservationIgnored let snapshots: SnapshotPublisher
    var watchRelay: WatchRelay { snapshots.watch }
    /// Whether this store may use the radio at all: a preview or a test says no.
    @ObservationIgnored let isLive: Bool
    @ObservationIgnored let root: URL
    @ObservationIgnored var transport: (any PendantTransport)?
    @ObservationIgnored var coordinator: DrainCoordinator?
    /// Whether a conflicting or held page waits on the owner, as the store last said; `nil` before it was read.
    @ObservationIgnored var pagesWaitingOnOwner: Bool?
    @ObservationIgnored var sourceStore: SourceStore?
    @ObservationIgnored var run: Task<Void, Never>?
    /// Crashes the app if the capture freezes (`FreezeWatch`); held for as long as the capture runs.
    @ObservationIgnored var freezeWatch: (any DispatchSourceTimer)?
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
    @ObservationIgnored let heyLifeDetector = HeyLifeDetector()
    @ObservationIgnored let heyLifeLiveWords = HeyLifeLiveWords(enabled: false)
    @ObservationIgnored var serverClient: (@Sendable () -> ServerClient?)?
    #if DEBUG
        var scenario: FakeScenario?
        @ObservationIgnored var fake: FakePendantTransport?
        @ObservationIgnored var fakeKnownPeripheral: UUID?
    #endif
    /// The last battery reading stored this launch.
    @ObservationIgnored var lastBatteryReading: BatteryReading?
    @ObservationIgnored let wakeLogURL: URL

    nonisolated static let knownDeviceKey = "pendantPeripheral"
    static let knownKindKey = "pendantKind"
    static let lastDeviceIDKey = "lastPendantDeviceID"

    func rememberKnownDevice(id: UUID, kind: DeviceKind?) {
        UserDefaults.standard.set(id.uuidString, forKey: Self.knownDeviceKey)
        UserDefaults.standard.set(kind?.rawValue, forKey: Self.knownKindKey)
        UserDefaults.standard.set((kind ?? Self.pairedKind).deviceID(for: id), forKey: Self.lastDeviceIDKey)
        Keychain.app.save(RememberedPendant(id: id, kind: kind?.rawValue).encoded, account: RememberedPendant.account)
    }
    nonisolated private static let savedRecordingModeKey = "pendantRecordingMode"
    /// The same stamp in the settings, which a backup or a transfer carries to a new iPhone, and in the Keychain's
    /// this-device-only items, which stay (`PendantStamp`).
    private static let stampKey = "pendantPhoneStamp"

    /// Reconciles the remembered pendant on launch: drops one restored from another iPhone's backup, mirrors a proven
    /// same-phone pairing into device-only Keychain for older installs, and recovers it after a same-phone reinstall.
    private static func reconcileRememberedPendant() {
        #if DEBUG
            if FakeScenario.selected != nil { return }
        #endif
        dropAnotherPhonesPendant()
        let defaults = UserDefaults.standard
        if let id = pairedPeripheral {
            // Backfill only once the stamp proves this pendant belongs to this physical iPhone.
            if defaults.string(forKey: stampKey) != nil,
                case .missing = Keychain.app.lookUp(RememberedPendant.account)
            {
                Keychain.app.save(
                    RememberedPendant(id: id, kind: defaults.string(forKey: knownKindKey)).encoded,
                    account: RememberedPendant.account)
            }
            return
        }
        guard case .found(let raw) = Keychain.app.lookUp(RememberedPendant.account),
            let remembered = RememberedPendant.parse(raw)
        else { return }
        defaults.set(remembered.id.uuidString, forKey: knownDeviceKey)
        defaults.set(remembered.kind, forKey: knownKindKey)
        let kind = remembered.kind.flatMap(DeviceKind.init(rawValue:)) ?? .limitless
        defaults.set(kind.deviceID(for: remembered.id), forKey: lastDeviceIDKey)
        stampPairedPeripheral()
    }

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
        Keychain.app.delete(RememberedPendant.account)
    }

    /// Marks the pendant just connected as this phone's.
    static func stampPairedPeripheral() {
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

    static func loadSavedRecordingMode(for peripheral: UUID?) -> Observed<Bool>? {
        guard let peripheral, let stored = UserDefaults.standard.data(forKey: savedRecordingModeKey) else { return nil }
        do {
            let saved = try JSONDecoder().decode(SavedRecordingMode.self, from: stored)
            return saved.peripheral == peripheral ? saved.mode : nil
        } catch {
            _ = report(error)
            return nil
        }
    }

    static func saveRecordingMode(_ mode: Observed<Bool>?, for peripheral: UUID?) {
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
    static let protection = FileProtectionType.completeUntilFirstUserAuthentication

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
    var isPairing = false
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
    func sendWantedLight() {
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
}
