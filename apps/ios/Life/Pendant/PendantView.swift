import AudioPipeline
import Capture
import Incidents
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import PendantProtocol
import ServerAPI
import SwiftUI
import Upload

/// Keeps the last fetched Pendant payload warm across opens so reopening paints immediately while live reads refresh.
@MainActor
private enum PendantCache {
    static var serverID: String?
    static var latest: LatestTurns?
    static var readiness: HeyLifeReadiness?

    static func sync(to serverID: String?) {
        guard self.serverID != serverID else { return }
        self.serverID = serverID
        latest = nil
        readiness = nil
    }
}

/// The one Pendant page, from its button, Settings, a link or a notification: this phone's live pendant, or the one
/// another paired phone holds.
struct PendantView: View {
    @Environment(CaptureStore.self) private var capture
    @Environment(ReportedPendantStore.self) private var reported

    var body: some View {
        let place = reported.place(isConnectedHere: capture.isConnectedHere, hasKnownPendant: capture.hasKnownPendant)
        if place.isElsewhere || !PhoneServices.permissions.contains(.bluetooth) {
            ReportedPendantView()
        } else {
            LocalPendantView()
        }
    }
}

/// The Pendant, full screen: what state it is in, what to do about it, where its sound is and what was heard last. Reads
/// the stores and the voice server; `PendantScreen` draws plain values so previews can show every state.
private struct LocalPendantView: View {
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @State private var reports = PhoneReport.Screen()
    @Environment(CaptureStore.self) private var capture
    @Environment(SyncStore.self) private var sync
    @Environment(LifeStore.self) private var life
    @Environment(\.scenePhase) private var scenePhase
    /// The voice server's last answer, kept while a read fails.
    @State private var latest: LatestTurns?
    /// Local Hey Life readiness from `read_hey_life_readiness`; `nil` on older hosts without the tool.
    @State private var readiness: HeyLifeReadiness?
    @State private var isReading = true
    /// Whether it answers, and when the last read ended.
    @State private var health = PullHealth()
    @State private var readAt = Date.now

    /// New words show within this; each read is one small answer, and only while the page is seen.
    private static let readsEvery: Duration = .seconds(2)

    var body: some View {
        let cachedLatest = PendantCache.serverID == sync.pairedServerID ? PendantCache.latest : nil
        let cachedReadiness = PendantCache.serverID == sync.pairedServerID ? PendantCache.readiness : nil
        CapturePendantScreen(
            capture: CaptureFacts(capture, uploads: sync.uploads),
            latest: latest ?? cachedLatest, journey: journey,
            heyLife: HeyLifeSetup(sync: sync, capture: capture, life: life, readiness: readiness ?? cachedReadiness),
            isReadingHeyLife: isReading,
            isVoiceServerReachable: !health.hasFailed,
            actions: PendantActions(capture: capture, sync: sync),
            firmwareBusy: capture.omiUpdate.holdsPairing,
            sayNone: onboarding?.pendantState == .undecided ? { onboarding?.setNoPendant(true) } : nil
        )
        // Refresh live evidence and resume interrupted Omi transfers only while this screen is active.
        .task(id: scenePhase == .active && capture.availability == .running) {
            guard scenePhase == .active else { return }
            await capture.watchLive()
        }
        .task(id: scenePhase == .active ? sync.server : nil) {
            guard scenePhase == .active else { return }
            await follow()
        }
        .task(id: scenePhase == .active && life.isPaired) {
            guard scenePhase == .active, life.isPaired else { return }
            await life.refreshSettings()
        }
        .task(id: scenePhase == .active && life.isPaired ? life.pairedOrigin : nil) {
            guard scenePhase == .active, life.isPaired else {
                readiness = nil
                return
            }
            PendantCache.sync(to: sync.pairedServerID)
            await readHeyLife()
        }
        .notesOpening(.pendant)
    }

    private var journey: SoundJourney {
        SoundJourney(
            held: whatIsNotOnTheMac(backlog: capture.shown.backlog, uploads: sync.uploads, now: readAt),
            wordless: latest?.wordless, isPaired: sync.isPaired, isComputerAway: health.isEstablished, now: readAt,
            isPendantWaiting: isPendantWaiting, betweenSyncs: capture.shown.completedBatchAt != nil,
            uploadFailed: sync.uploads?.lastError != nil, cooling: !DerivedAudioWorker.allowsSpeech())
    }

    private var isPendantWaiting: Bool {
        guard case .ready = capture.shown.connection else { return true }
        if case .failed = capture.shown.sync { return true }
        return false
    }

    /// Setup can finish at the computer after the phone pairs: asked again until his computer said how Hey Life stands and
    /// whether it knows his voice.
    private func readHeyLife() async {
        for delay in [0, 5, 15, 30, 60, 120, 240] {
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            async let voice = sync.readVoice()
            let loaded = await HeyLifeSetup.readReadiness(using: life.api)
            _ = await voice
            guard !Task.isCancelled else { return }
            (readiness, isReading) = (loaded, false)
            if PendantCache.serverID == sync.pairedServerID { PendantCache.readiness = loaded }
            if loaded != nil, sync.voiceChecks.hasProfile != nil { return }
        }
    }

    /// Reads what was heard last until the page or the app goes away, or another server is paired.
    private func follow() async {
        PendantCache.sync(to: sync.pairedServerID)
        if sync.server == nil { latest = nil }
        while !Task.isCancelled, let client = sync.client {
            do {
                let result = try await client.latestTurns()
                guard !Task.isCancelled else { return }
                latest = result
                if PendantCache.serverID == sync.pairedServerID { PendantCache.latest = result }
                health.succeeded()
                readAt = .now
                if let report = reports.sync(
                    journey.standing.reportName, newest: result.passages.first?.startAt,
                    storedThrough: sync.uploads?.storedThrough, now: readAt)
                {
                    onboarding?.reporter.send(report)
                }
            } catch {
                guard !Task.isCancelled else { return }
                health.failed(error)
                readAt = .now
                if let report = reports.sync(
                    "read_failed", newest: nil, storedThrough: sync.uploads?.storedThrough, now: readAt)
                {
                    onboarding?.reporter.send(report)
                }
            }
            do { try await Task.sleep(for: Self.readsEvery) } catch { return }
        }
    }
}

extension PendantReading.State {
    /// The big word: a state, said as a sentence.
    var word: String {
        switch self {
        case .recording: GlanceCopy.recordingLabel
        case .syncing: "Receiving live audio."
        case .notRecording: "Not recording."
        case .outOfRange: "Out of range."
        case .notConnected: "Not connected."
        case .full: "Full."
        case .noPendant: "No pendant."
        case .checking: "Checking."
        }
    }
}

extension DeviceKind {
    var modelName: String {
        switch self {
        case .limitless: "Limitless Pendant"
        case .omi: "Omi"
        }
    }
}

private extension SoundJourney.Standing {
    var reportName: String {
        switch self {
        case .caughtUp: "no_queue"
        case .gaveUp: "gave_up"
        case .leavingPendant: "from_pendant"
        case .cooling: "cooling"
        case .leavingPhone: "from_phone"
        case .gettingWords: "transcribing"
        case .wordsLate: "words_late"
        case .transcriptionOff: "transcription_off"
        case .computerAway: "computer_away"
        case .notPaired: "not_paired"
        case .pendantAway: "pendant_away"
        case .waitingForSync: "waiting_sync"
        case .betweenSyncs: "between_syncs"
        case .uploadFailed: "upload_failed"
        case .preparingUpload: "preparing"
        case .checking: "checking"
        }
    }
}
