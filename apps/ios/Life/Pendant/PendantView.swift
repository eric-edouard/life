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

/// The Pendant, full screen: what state it is in, what to do about it, where its sound is and what was heard last. Reads
/// the stores and the voice server; `PendantScreen` draws plain values so previews can show every state.
struct PendantView: View {
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @State private var reports = PhoneReport.Screen()
    @Environment(CaptureStore.self) private var capture
    @Environment(SyncStore.self) private var sync
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.scenePhase) private var scenePhase
    /// The voice server's last answer, kept while a read fails.
    @State private var latest: LatestTurns?
    /// Local Hey Life readiness from `read_hey_life_readiness`; `nil` on older hosts without the tool.
    @State private var readiness: HeyLifeReadiness?
    @State private var isReadinessActionBusy = false
    /// Whether it answers, and when the last read ended.
    @State private var health = PullHealth()
    @State private var readAt = Date.now

    /// New words show within this; each read is one small answer, and only while the page is seen.
    private static let readsEvery: Duration = .seconds(2)

    var body: some View {
        PendantScreen(
            capture: CaptureFacts(capture, macDictatingSince: sync.macDictatingSince, uploads: sync.uploads),
            latest: latest, journey: journey,
            readiness: readiness,
            isInstantFeedbackOn: sync.feed.switches?.heyLife == true,
            didOptOutInstantFeedback: didOptOutInstantFeedback,
            isAIAccountExpired: HeyLifeReadinessModel.isAIAccountExpired(integrations: life.integrations.value),
            isReadinessActionBusy: isReadinessActionBusy,
            onReadinessAction: { blocker in Task { await handleReadinessAction(blocker) } },
            actions: PendantActions(capture: capture, sync: sync), offersVoiceSetup: capture.hasKnownPendant,
            firmwareBusy: capture.omiUpdate.holdsPairing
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
        .task(id: scenePhase == .active && life.isPaired ? life.pairedOrigin : nil) {
            guard scenePhase == .active, life.isPaired else {
                readiness = nil
                return
            }
            readiness = await HeyLifeReadinessModel.load(using: life.api)
        }
        .onChange(of: sync.feed.switches?.heyLife, initial: true) { _, enabled in
            guard enabled == true, let server = sync.pairedServerID else { return }
            Self.markFeedbackSeenEnabled(for: server)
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

    private var didOptOutInstantFeedback: Bool {
        let wasEnabled = sync.pairedServerID.map(Self.wasFeedbackSeenEnabled(for:)) ?? false
        return HeyLifeReadinessModel.didOptOutInstantFeedback(
            settings: life.settings.value,
            previouslyEnabledOnPairing: wasEnabled
        )
    }

    private static let feedbackSeenKey = "heyLife.feedbackSeenEnabledServers"

    private static func wasFeedbackSeenEnabled(for server: String) -> Bool {
        Set(UserDefaults.standard.stringArray(forKey: feedbackSeenKey) ?? []).contains(server)
    }

    private static func markFeedbackSeenEnabled(for server: String) {
        var seen = Set(UserDefaults.standard.stringArray(forKey: feedbackSeenKey) ?? [])
        guard seen.insert(server).inserted else { return }
        UserDefaults.standard.set(Array(seen), forKey: feedbackSeenKey)
    }

    private func handleReadinessAction(_ blocker: HeyLifeReadinessModel.Blocker) async {
        guard !isReadinessActionBusy else { return }
        switch blocker {
        case .instantFeedbackOff:
            isReadinessActionBusy = true
            defer { isReadinessActionBusy = false }
            let failure = await life.enableHeyLife()
            if failure == nil {
                if let server = sync.pairedServerID { Self.markFeedbackSeenEnabled(for: server) }
                sync.run()
                readiness = await HeyLifeReadinessModel.load(using: life.api)
            }
        case .voiceOftenMissed:
            isReadinessActionBusy = true
            defer { isReadinessActionBusy = false }
            guard let client = sync.client else {
                door?.open(.settings(.ownerVoice))
                return
            }
            let turns = (readiness?.missedWakeTurns ?? []).map {
                OwnerVoiceTurnInput(jobId: $0.jobId, turnIndex: $0.turnIndex)
            }
            let clips = (try? await client.ownerVoiceCandidates(turns: turns)) ?? []
            guard !clips.isEmpty else {
                door?.open(.settings(.ownerVoice))
                return
            }
            let status = try? await client.readOwnerVoice()
            door?.open(
                .ownerVoiceClips(
                    OwnerVoiceClipsPresentation(
                        clips: clips,
                        initialExemplars: status?.exemplars ?? 0,
                        confirm: { clip in
                            try await client.confirmOwnerVoice(
                                jobId: clip.jobId, turnIndex: clip.turnIndex, start: clip.start, end: clip.end)
                        },
                        readStatus: { try await client.readOwnerVoice() },
                        onFinished: { _ in
                            Task { readiness = await HeyLifeReadinessModel.load(using: life.api) }
                        }
                    )
                )
            )
        case .pendantDisconnected, .computerUnreachable, .aiAccountExpired:
            break
        }
    }

    /// Reads what was heard last until the page or the app goes away, or another server is paired.
    private func follow() async {
        if sync.server == nil { latest = nil }
        while !Task.isCancelled, let client = sync.client {
            do {
                let result = try await client.latestTurns()
                guard !Task.isCancelled else { return }
                latest = result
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
        case .waitsForMac: "helper_away"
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
