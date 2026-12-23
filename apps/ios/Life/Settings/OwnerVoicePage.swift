import CaptureTypes
import CryptoKit
import LifeNavigation
import LifeTransport
import LifeUI
import LifeWire
import ServerAPI
import SwiftUI
import Timeline
import UIKit

private enum VoiceSetupSkipped {
    static let storageKey = "voiceSetup.skippedServers"

    static func isSkipped(server: String) -> Bool {
        Set(UserDefaults.standard.stringArray(forKey: storageKey) ?? []).contains(digest(server))
    }

    static func markSkipped(server: String) {
        let id = digest(server)
        var skipped = Set(UserDefaults.standard.stringArray(forKey: storageKey) ?? [])
        guard skipped.insert(id).inserted else { return }
        UserDefaults.standard.set(Array(skipped), forKey: storageKey)
    }

    private static func digest(_ server: String) -> String {
        Data(SHA256.hash(data: Data(server.utf8))).base64EncodedString()
    }
}

struct OwnerVoiceInvitation: View {
    var isOnboarding = false
    @Environment(SyncStore.self) private var sync
    @Environment(CaptureStore.self) private var capture
    var body: some View {
        if let server = sync.pairedServerID {
            let offer = VoiceInvitation(server: server, hasPendant: capture.hasKnownPendant)
            VoiceOffer(offer: offer, isOnboarding: isOnboarding).id(offer)
        }
    }
}

private struct VoiceOffer: View {
    @Environment(OnboardingStore.self) private var onboarding
    @State private var reports = PhoneReport.Screen()
    let offer: VoiceInvitation
    let isOnboarding: Bool
    @Environment(SyncStore.self) private var sync
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scene
    @State private var status: OwnerVoiceState.Invitation?
    @State private var skipped = false
    @State private var canRecord = true
    @State private var zoomScope: UUID = .init()

    private var isOpen: Bool {
        door.shown.contains { page in
            switch page.what {
            case .settings(.ownerVoice), .settingsPage(.ownerVoice): true
            default: false
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            let isThinOffer = sync.voiceChecks.isThin
            let offersSetup =
                !skipped && status == .offer
                && (sync.voiceChecks.hasProfile == false || isThinOffer)
            if offer.hasPendant && !isThinOffer && (isOnboarding || offersSetup) {
                Text("Ask with “Hey Life”").font(.heading)
                Text(
                    "Say “Hey Life” and ask your question. Life can reply after your recording syncs. With instant feedback, your iPhone can show “Life is listening…” right away."
                )
                .font(.line).foregroundStyle(Palette.muted)
            }
            if offersSetup {
                if isThinOffer {
                    Text("Confirm your voice").font(.heading)
                    Text(canRecord ? "Confirm a few clips or record one with your pendant." : "Confirm a few clips.")
                        .font(.line).foregroundStyle(Palette.muted)
                    HStack {
                        Button("Review clips") {
                            openVoice()
                        }.buttonStyle(.pill(.filled, size: .row)).pageZoomSource(zoomID(zoomScope))
                        Button(UICopy.skip) { skipInvitation() }.buttonStyle(.pill(.quiet, size: .row))
                            .onAppear { reportOffer("offered") }
                    }
                } else {
                    if !offer.hasPendant {
                        Text("Help Life recognize your voice").font(.heading)
                        Text("Read one short phrase. You can also do this later in Settings.")
                            .font(.line).foregroundStyle(Palette.muted)
                    }
                    HStack {
                        Button(offer.hasPendant ? "Set up instant feedback" : "Set up") {
                            openVoice()
                        }.buttonStyle(.pill(.filled, size: .row)).pageZoomSource(zoomID(zoomScope))
                        Button(UICopy.skip) { skipInvitation() }.buttonStyle(.pill(.quiet, size: .row))
                            .onAppear { reportOffer("offered") }
                    }
                }
            } else if isOnboarding && !skipped && !isOpen && status == .waiting && sync.voiceChecks.hasProfile != true {
                Text(
                    "Voice setup isn’t ready yet. You can continue and check Settings › Pendant › Voice and alerts › Voice recognition later."
                )
                .font(.line).foregroundStyle(Palette.muted)
            }
        }
        .onAppear { skipped = VoiceSetupSkipped.isSkipped(server: offer.dismissalID) }
        .task(id: scene == .active && !skipped && !isOpen) { await pollOwnerVoiceNeeded() }
    }

    /// First setup has no tab to push on, so there it is a sheet. Elsewhere the offer stays under the page, which closes
    /// back into its button.
    private func openVoice() {
        if isOnboarding {
            status = nil
            door.open(.settings(.ownerVoice))
        } else {
            door.openSettings(.ownerVoice, zoomFrom: zoomID(zoomScope))
        }
    }

    private func reportOffer(_ state: String) {
        guard sync.pairedServerID == offer.server, let report = reports.voice(state, practice: false) else { return }
        onboarding.reporter.send(report)
    }

    private func skipInvitation() {
        reportOffer("skipped")
        VoiceSetupSkipped.markSkipped(server: offer.dismissalID)
        skipped = true
    }

    private func pollOwnerVoiceNeeded() async {
        guard scene == .active, !skipped, !isOpen else { return }
        // Setup and local speech installation can finish after the phone pairs.
        for delay in [0, 5, 15, 30, 60, 120, 240] {
            if delay > 0 {
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            }
            guard !Task.isCancelled, sync.pairedServerID == offer.server else { return }
            let ticket = sync.voiceChecks.begin()
            let reply: OwnerVoiceStatus?
            if let client = sync.client {
                do { reply = try await client.readOwnerVoice() } catch { reply = nil }
            } else {
                reply = nil
            }
            guard !Task.isCancelled, sync.pairedServerID == offer.server else { return }
            canRecord = reply?.canRecord != false
            if let reply, reply.state == .ready || reply.state == .needed {
                sync.voiceChecks.resolve(ticket, hasProfile: reply.state == .ready, isThin: reply.isThin)
            }
            status = OwnerVoiceState.Invitation(reply, skipped: skipped)
            if status != .waiting { return }
        }
    }
}

struct OwnerVoicePage: View {
    #if DEBUG
        /// Synthetic state injected by debug screenshot poses (`OwnerVoiceDemo`), bypassing live server calls.
        struct DemoFixture {
            let status: OwnerVoiceStatus
            let candidates: [OwnerVoiceCandidate]
            let hasPendant: Bool
            let feedbackEnabled: Bool
        }
        var demoFixture: DemoFixture?
    #endif

    /// Optional override for tests/previews; `nil` reads `read_hey_life_readiness` from the paired Life host.
    var missedWakes: (any MissedWakeTurnsSource)?
    /// He asked for another sample: the recording opens at once, his voice already set up.
    var recordsAtOnce = false
    @Environment(SyncStore.self) private var sync

    var body: some View {
        Group {
            #if DEBUG
                if let demoFixture {
                    OwnerVoiceSetup(server: "demo", missedWakes: missedWakes, demoFixture: demoFixture)
                } else if let server = sync.pairedServerID {
                    OwnerVoiceSetup(server: server, missedWakes: missedWakes, recordsAtOnce: recordsAtOnce).id(server)
                } else {
                    SettingsScroll { Text("Pair this iPhone with your computer first.") }
                }
            #else
                if let server = sync.pairedServerID {
                    OwnerVoiceSetup(server: server, missedWakes: missedWakes, recordsAtOnce: recordsAtOnce).id(server)
                } else {
                    SettingsScroll { Text("Pair this iPhone with your computer first.") }
                }
            #endif
        }.navigationTitle("Your voice")
    }
}

struct LiveMissedWakeTurns: MissedWakeTurnsSource {
    let api: any LifeAPI

    func readMissedWakeTurns() async throws -> [OwnerVoiceTurnInput] {
        try await api.readHeyLifeReadiness().missedWakeTurns.map {
            OwnerVoiceTurnInput(jobId: $0.jobId, turnIndex: $0.turnIndex)
        }
    }
}

private struct OwnerVoiceSetup: View {
    let server: String
    let missedWakes: (any MissedWakeTurnsSource)?
    var recordsAtOnce = false
    #if DEBUG
        var demoFixture: OwnerVoicePage.DemoFixture?
    #endif
    @Environment(SyncStore.self) private var sync
    @Environment(CaptureStore.self) private var pendant
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var preflight: VoicePreflight?
    @State private var warming: Task<Void, Never>?
    @State private var exercise: PendantExercise?
    @State private var sampleEnd: Date?
    @State private var usingPendant = false
    @Environment(PlaybackStore.self) private var playback
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scene
    @Environment(\.colorScheme) private var colorScheme
    @State private var client: ServerClient?
    @State private var capture: DictationCapture?
    @State private var work: Task<Void, Never>?
    @State private var preview: Task<Void, Never>?
    @State private var playbackID = UUID().uuidString
    @State private var confirmed = false
    @State private var note: String?
    @State private var mode = Mode.voice
    @State private var feedbackEnabled = false
    @State private var checkingPractice = true
    @State private var wakeSeeds: WakeSeedStatus?
    @State private var voiceStatus: OwnerVoiceStatus?
    @State private var candidates: [OwnerVoiceCandidate] = []
    @State private var checkingCandidates = false
    @Environment(OnboardingStore.self) private var onboarding
    @State private var reports = PhoneReport.Screen()
    @State private var stage = Stage.checking
    @State private var liveWake: LiveWakeConfirmation?
    /// The recording `recordsAtOnce` asked for has opened: once, so what follows it is the usual page.
    @State private var hasOpenedRecording = false

    private var hasKnownPendant: Bool {
        #if DEBUG
            if let demoFixture { return demoFixture.hasPendant }
        #endif
        return pendant.hasKnownPendant
    }

    private func reportStage(_ name: String) {
        // Unavailable practice falls back to the existing profile, even while still in wake mode.
        if mode == .wake && name == "ready" { return }
        guard sync.pairedServerID == server, let report = reports.voice(name, practice: mode == .wake) else { return }
        onboarding.reporter.send(report)
    }

    private enum Mode { case voice, wake }

    private enum Stage {
        case checking, prompt, starting, recording(Date), stopping, review(Data), saving, ready, enablingFeedback,
            wakeReady,
            denied, failed

        /// Nothing of his is being recorded or saved.
        var isStill: Bool {
            switch self {
            case .prompt, .denied, .failed: true
            case .checking, .starting, .recording, .stopping, .review, .saving, .ready, .enablingFeedback, .wakeReady:
                false
            }
        }

        var reportName: String {
            switch self {
            case .checking: "checking"
            case .prompt: "prompt"
            case .starting: "starting"
            case .recording: "recording"
            case .stopping: "stopping"
            case .review: "review"
            case .saving: "saving"
            case .ready: "ready"
            case .wakeReady: "practice_saved"
            case .enablingFeedback: "enabling"
            case .denied: "mic_denied"
            case .failed: "failed"
            }
        }
    }

    var body: some View {
        SettingsScroll {
            VStack(spacing: Metrics.Spacing.l) {
                if case .ready = stage {
                    if voiceStatus?.isThin == true {
                        thinReadySection
                    } else {
                        Glyph(.tick).foregroundStyle(Palette.ok)
                        Text("Your voice is set up").font(.onboardingTitle)
                        if hasKnownPendant {
                            Text(
                                "Say “Hey Life” and ask your pendant a question. Even with feedback off, Life can reply after it transcribes your recording."
                            )
                            .font(.onboardingLead).foregroundStyle(Palette.muted)
                            Text(
                                "With instant feedback, your iPhone can show “Life is listening…” when it hears you through your connected pendant. The answer comes later."
                            )
                            .font(.line).foregroundStyle(Palette.muted)
                            if feedbackEnabled {
                                Text("Instant feedback is on").font(.heading)
                                notificationCard
                                liveWakeCard
                                Button("Done") { dismiss() }.buttonStyle(.pill(.filled))
                                practice
                            } else {
                                if let note { Text(note).font(.line).foregroundStyle(Palette.muted) }
                                Button("Enable instant feedback") {
                                    startEnableFeedback()
                                }.buttonStyle(.pill(.filled))
                                Button("Done") { dismiss() }.buttonStyle(.pill(.quiet))
                            }
                        } else {
                            Button("Done") { dismiss() }.buttonStyle(.pill(.filled))
                            practice
                        }
                    }
                } else if case .enablingFeedback = stage {
                    ProgressView("Turning on instant feedback…")
                } else if case .wakeReady = stage {
                    Glyph(.tick).foregroundStyle(Palette.ok)
                    Text("“Hey Life” sample saved").font(.onboardingTitle)
                    Text("Your computer saved these examples for future training.")
                        .font(.onboardingLead).foregroundStyle(Palette.muted)
                    Button("Done") { dismiss() }.buttonStyle(.pill(.filled))
                } else {
                    Glyph(.mic).foregroundStyle(Palette.ai)
                    if let note {
                        Text(note).font(.onboardingLead).foregroundStyle(Palette.muted)
                    }
                    controls
                    if case .saving = stage {
                        Text(
                            mode == .wake
                                ? "Saving your “Hey Life” sample on your computer."
                                : "Your computer is checking the sample."
                        )
                        .font(.line)
                    } else {
                        Button(mode == .wake ? UICopy.skip : "Cancel") {
                            reportStage(mode == .wake ? "skipped" : "cancelled")
                            if mode == .voice, voiceStatus?.state == .ready {
                                discard()
                                enterReadyState()
                            } else {
                                discard(); dismiss()
                            }
                        }.buttonStyle(.pill(.quiet))
                    }
                    if stage.isStill { SkipSetupStep(place: .page(.ownerVoice)) { dismiss() } }
                }
            }
            .frame(maxWidth: .infinity)
            .multilineTextAlignment(.center)
            .foregroundStyle(Palette.fg)
        }
        .scrollIndicators(.hidden)
        .onChange(of: stage.reportName, initial: true) { _, name in reportStage(name) }
        .onAppear { check() }
        .onDisappear { discard() }
        .onChange(of: scene) { _, phase in
            if phase == .active, case .ready = stage { refreshPermissionsIfNeeded() }
            if phase == .background || (usingPendant && phase != .active) {
                stopPlayback()
                switch stage {
                case .starting, .recording, .stopping: interrupted()
                default: break
                }
            }
        }
    }

    private func pendantReadiness(at now: Date = .now) -> PendantVoiceReadiness {
        PendantVoiceReadiness(
            status: pendant.status, paired: pendant.knownPeripheral, kind: CaptureStore.pairedKind,
            preflight: preflight, now: now)
    }

    private var notificationPrompt: VoiceNotificationPrompt {
        switch onboarding.permissions.notifications {
        case .allowed: .authorized
        case .off: .denied
        case .notAsked, .limited, .half, .asked, .skipped: .notDetermined
        }
    }

    private var isRequestingNotifications: Bool {
        onboarding.permissions.asks[.notifications] == .saving
    }

    @ViewBuilder private var notificationCard: some View {
        let prompt = notificationPrompt
        if let headline = prompt.headline,
            let detail = prompt.detail,
            let actionLabel = prompt.actionLabel
        {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text(headline).font(.bodyStrong).foregroundStyle(Palette.fg)
                Text(detail).font(.line).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
                if prompt == .notDetermined {
                    Button(isRequestingNotifications ? "Asking…" : actionLabel) {
                        Task { await onboarding.permissions.ask(.notifications) }
                    }
                    .buttonStyle(.pill(.filled, size: .row))
                    .disabled(isRequestingNotifications)
                    .accessibilityIdentifier("ownerVoice.enableNotifications")
                } else {
                    Button(actionLabel, action: openNotificationSettings)
                        .buttonStyle(.pill(.filled, size: .row))
                        .accessibilityIdentifier("ownerVoice.openNotificationSettings")
                }
            }
            .multilineTextAlignment(.leading)
            .padding(Metrics.Spacing.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .card(Palette.tile)
            .accessibilityIdentifier("ownerVoice.notificationPrompt")
            .motion(Motion.standard, value: prompt)
        }
    }

    @ViewBuilder private var liveWakeCard: some View {
        let heard = liveWake?.hasHeardWake(lastWakeAt: sync.lastWakeHeardAt) == true
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if heard {
                HStack(spacing: Metrics.Spacing.s) {
                    Glyph(.tick).foregroundStyle(Palette.ok)
                    Text("Heard “Hey Life”").font(.bodyStrong).foregroundStyle(Palette.ok)
                }
                Text("Your pendant and instant feedback are working.")
                    .font(.line).foregroundStyle(Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text("Try saying “Hey Life”").font(.bodyStrong).foregroundStyle(Palette.fg)
                Text(
                    "Optional. Say “Hey Life” with your pendant on to check instant feedback, or tap Done whenever you’re ready."
                )
                .font(.line).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .multilineTextAlignment(.leading)
        .padding(Metrics.Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(Palette.tile)
        .accessibilityIdentifier("ownerVoice.liveWakeTest")
        .motion(Motion.standard, value: heard)
    }

    private var thinSecondaryInk: Color {
        colorScheme == .dark ? Palette.fg.opacity(0.76) : Palette.muted
    }

    @ViewBuilder private var thinReadySection: some View {
        let hasEnoughClips = candidates.count >= OwnerVoiceCandidate.minimumToOffer
        let canRecord = hasKnownPendant && voiceStatus?.canRecord != false
        VStack(spacing: Metrics.Spacing.xl) {
            VStack(spacing: Metrics.Spacing.m) {
                Text("Confirm your voice")
                    .font(.onboardingTitle)
                    .accessibilityIdentifier("ownerVoice.thinTitle")
                Text("Confirm a few clips so Life recognizes you.")
                    .font(.onboardingLead)
                    .foregroundStyle(thinSecondaryInk)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.top, Metrics.Spacing.s)

            VStack(spacing: Metrics.Spacing.s) {
                if checkingCandidates {
                    HStack(spacing: Metrics.Spacing.s) {
                        Spinner(size: .small)
                        Text("Checking recent clips…").font(.line).foregroundStyle(thinSecondaryInk)
                    }
                }
                if hasEnoughClips {
                    Button("Review clips") {
                        openClipsSheet()
                    }
                    .buttonStyle(.pill(.filled))
                    .accessibilityIdentifier("ownerVoice.listenRequests")
                }
                if canRecord {
                    Button("Record with pendant") {
                        startAddingPendantSample()
                    }
                    .buttonStyle(.pill(hasEnoughClips ? .quiet : .filled))
                    .accessibilityIdentifier("ownerVoice.addPendantSample")
                }
                if !checkingCandidates && !hasEnoughClips && !canRecord {
                    Text((voiceStatus ?? OwnerVoiceStatus(state: .ready)).fewClipsLine)
                        .font(.line).foregroundStyle(thinSecondaryInk)
                }
            }

            if hasKnownPendant {
                VStack(spacing: Metrics.Spacing.m) {
                    if feedbackEnabled {
                        Text("Instant feedback is on.")
                            .font(.line)
                            .foregroundStyle(thinSecondaryInk)
                            .fixedSize(horizontal: false, vertical: true)
                        notificationCard
                        practice
                    } else {
                        if let note { Text(note).font(.line).foregroundStyle(thinSecondaryInk) }
                        Button("Enable instant feedback") {
                            startEnableFeedback()
                        }.buttonStyle(.pill(.quiet))
                    }
                }
            } else {
                practice
            }
        }
    }

    private func openClipsSheet() {
        guard let client else { return }
        let clips = candidates
        let initial = voiceStatus?.exemplars ?? 0
        door?.open(
            .ownerVoiceClips(
                OwnerVoiceClipsPresentation(
                    clips: clips,
                    initialExemplars: initial,
                    confirm: { clip in
                        try await client.confirmOwnerVoice(
                            jobId: clip.jobId, turnIndex: clip.turnIndex, start: clip.start, end: clip.end)
                    },
                    readStatus: {
                        try await client.readOwnerVoice()
                    },
                    onFinished: { total in
                        if let total {
                            let updated = OwnerVoiceStatus(
                                state: .ready, exemplars: total, takesRecordings: voiceStatus?.takesRecordings)
                            voiceStatus = updated
                            sync.voiceChecks.resolve(
                                sync.voiceChecks.begin(), hasProfile: true, isThin: updated.isThin)
                        }
                        check()
                    }
                )
            )
        )
    }

    private func startAddingPendantSample() {
        mode = .voice
        note = nil
        prompt()
    }

    private func enterReadyState() {
        stage = .ready
        if liveWake == nil { liveWake = LiveWakeConfirmation(enteredReadyAt: .now) }
        refreshPermissionsIfNeeded()
    }

    @ViewBuilder private var practice: some View {
        if checkingPractice {
            ProgressView("Checking practice…")
        } else if wakeSeeds == nil {
            Text("Couldn’t check “Hey Life” practice.").font(.line).foregroundStyle(Palette.muted)
            Button("Check again") { check() }.buttonStyle(.pill(.quiet))
        } else if let wakeSeeds, wakeSeeds.state == .needed || wakeSeeds.state == .ready {
            Text("You can also say “Hey Life” three times to save a sample for future training.")
                .font(.line).foregroundStyle(Palette.muted)
            Button(wakeSeeds.state == .ready ? "Add “Hey Life” sample" : "Practice “Hey Life”") {
                enterWakeMode()
            }.buttonStyle(.pill(.quiet))
        }
    }

    @ViewBuilder private var controls: some View {
        switch stage {
        case .checking: ProgressView("Checking your voice setup…")
        case .prompt, .starting, .recording:
            if mode == .voice {
                if case .prompt = stage, pendant.hasKnownPendant {
                    Text(
                        "You can ask with “Hey Life” and get a reply after sync. Save your voice for instant feedback when your iPhone hears you."
                    )
                    .font(.line).foregroundStyle(Palette.muted)
                }
                if case .recording = stage {
                    Text(usingPendant ? "Speak now with your pendant on" : "Speak now into your iPhone")
                        .font(.heading)
                }
                Text(
                    "“This morning I took the long way home through the park. The air was cool, the streets were quiet, and the bakery had just opened. I stopped for some bread and walked home in the sunshine. Tomorrow I might take a different route and see where it leads.”"
                )
                .font(.onboardingLead).fixedSize(horizontal: false, vertical: true)
            }
            switch stage {
            case .recording(let start):
                if mode == .wake {
                    WakeGuide(start: start)
                } else {
                    Text(timerInterval: start...start.addingTimeInterval(20), countsDown: true).monospacedDigit()
                    Button("Stop") { stop() }.buttonStyle(.pill(.filled))
                }
            case .starting:
                if usingPendant {
                    let readiness = pendantReadiness()
                    if let progress = readiness.startingProgress {
                        VStack(spacing: Metrics.Spacing.s) {
                            ProgressView(value: progress).tint(Palette.fg)
                            Text(readiness.startingLine).font(.line).foregroundStyle(Palette.muted)
                                .monospacedDigit()
                        }
                        .accessibilityIdentifier("ownerVoice.pendantStarting")
                    } else {
                        ProgressView(readiness.startingLine)
                            .accessibilityIdentifier("ownerVoice.pendantStarting")
                    }
                    Text("Wait for the prompt, or use your iPhone now while earlier audio syncs.")
                        .font(.line).foregroundStyle(Palette.muted)
                    Button("Record on iPhone instead") {
                        discard(); record()
                    }.buttonStyle(.pill(.quiet))
                        .accessibilityIdentifier("ownerVoice.usePhoneInstead")
                } else {
                    ProgressView("Opening microphone…")
                }
            default:
                Text(
                    mode == .wake
                        ? "In a quiet place, say “Hey Life” once at each of three prompts. The recording stops automatically."
                        : "In a quiet place, read this aloud at your usual pace. Tap Stop when you finish."
                )
                .font(.onboardingLead).foregroundStyle(Palette.muted)
                if pendant.hasKnownPendant {
                    let expiry = preflight.map { [$0.requested.addingTimeInterval(15.1)] } ?? []
                    TimelineView(.explicit(expiry)) { timeline in
                        let readiness = pendantReadiness(at: timeline.date)
                        Text(readiness.promptLine)
                            .font(.line)
                            .foregroundStyle(readiness == .ready ? Palette.ok : Palette.muted)
                            .accessibilityIdentifier("ownerVoice.pendantReadiness")
                    }
                    Button("Start with pendant") { preparePendant() }.buttonStyle(.pill(.filled))
                    Text(
                        "Wear it as usual. Wait for the prompt. Your pendant records and backs up as usual, even if you cancel."
                    )
                    .font(.line).foregroundStyle(Palette.muted)
                    Button("Record on iPhone instead") { record() }.buttonStyle(.pill(.quiet))
                        .accessibilityIdentifier("ownerVoice.usePhoneInstead")
                } else {
                    Button("Record on iPhone") { record() }.buttonStyle(.pill(.filled))
                }
            }
        case .stopping:
            ProgressView(usingPendant ? "Getting your sample from the pendant…" : "Finishing recording…")
        case .review(let sample):
            Text("Is that just you?").font(.onboardingTitle)
            Text(
                mode == .wake
                    ? "Check that only you are speaking. Your paired computer will keep this clip for “Hey Life” training."
                    : usingPendant
                        ? "Check that only you are speaking. Save adds a voice profile on your paired computer. Your normal pendant recording stays in your library."
                        : "Listen for other voices. Save sends this clip only to your paired computer. It keeps a voice profile and discards the clip."
            )
            .font(.onboardingLead).foregroundStyle(Palette.muted)
            if playback.playingID == playbackID {
                Button("Stop playback") { stopPlayback() }.buttonStyle(.pill(.quiet))
            } else {
                Button("Play sample") { listen(sample) }.buttonStyle(.pill(.quiet))
            }
            Toggle(
                mode == .wake
                    ? "Only my voice. Keep this clip on my computer."
                    : "Only my voice",
                isOn: $confirmed
            )
            .font(.line)
            .tint(Palette.switchOn)
            let enableOnSave = mode == .voice && hasKnownPendant && !feedbackEnabled
            if enableOnSave {
                Text("Saving also turns on instant “Hey Life” feedback for your pendant.")
                    .font(.line).foregroundStyle(Palette.muted)
            }
            Button(mode == .wake ? "Save “Hey Life” sample" : "Save voice") {
                save(sample, enableOnSave: enableOnSave)
            }.buttonStyle(.pill(.filled)).disabled(!confirmed)
            Button("Record again") {
                discard(); note = nil; prompt()
            }.buttonStyle(.pill(.quiet))
        case .saving: ProgressView("Saving…")
        case .denied:
            Button("Open Settings", action: openAppSettings).buttonStyle(.pill(.filled))
            Button("Try again") { record() }.buttonStyle(.pill(.quiet))
        case .failed:
            Button("Check again") { check() }.buttonStyle(.pill(.filled))
        case .ready, .enablingFeedback, .wakeReady: EmptyView()
        }
    }

    private func check() {
        #if DEBUG
            if let demoFixture {
                voiceStatus = demoFixture.status
                candidates = demoFixture.candidates
                checkingCandidates = false
                checkingPractice = false
                wakeSeeds = WakeSeedStatus(state: .unavailable, count: 0, target: 3)
                feedbackEnabled = demoFixture.feedbackEnabled
                if demoFixture.status.state == .unavailable {
                    fail(demoFixture.status.unavailableLine)
                } else {
                    enterReadyState()
                }
                return
            }
        #endif
        guard sync.pairedServerID == server, let pinned = sync.client else {
            fail("Pair this iPhone with your computer first.")
            return
        }
        client = pinned
        stage = .checking
        note = nil
        work = Task {
            do {
                let ticket = sync.voiceChecks.begin()
                let status = try await pinned.readOwnerVoice()
                guard !Task.isCancelled else { return }
                await apply(status, ticket: ticket)
            } catch {
                guard !Task.isCancelled else { return }
                reportStage("check_failed")
                switch error {
                case let reply as ServerClient.ClientError where reply.refusesVoiceSetup:
                    fail("Your computer doesn’t offer voice setup. Update Life on your computer, then check again.")
                case ServerClient.ClientError.server(401, _, _), ServerClient.ClientError.notPaired:
                    fail("Check this iPhone’s pairing with Life on your computer.")
                case ServerClient.ClientError.server, is DecodingError:
                    fail("Life on your computer couldn’t check your voice setup. Try again in a moment.")
                default:
                    fail("Couldn’t reach your computer. Make sure it’s awake and Life is running.")
                }
            }
        }
    }

    private func prompt() {
        stage = .prompt
        guard sync.library != nil,
            let request = VoicePreflight(
                status: pendant.status, paired: pendant.knownPeripheral, kind: CaptureStore.pairedKind, now: .now)
        else { return }
        warming = Task {
            guard !Task.isCancelled,
                request.matches(
                    pendant.status, paired: pendant.knownPeripheral, kind: CaptureStore.pairedKind, now: .now)
            else { return }
            preflight = request
            if case .ready = pendant.status.connection { await pendant.syncNow() }
        }
    }

    private func cancelPreflight() {
        warming?.cancel()
        warming = nil
        preflight = nil
    }

    private func preparePendant() {
        note = nil
        usingPendant = true
        stage = .starting
        work = Task {
            do {
                let run = try await PendantExercise.begin(pendant, sync: sync, preflight: preflight)
                try Task.checkCancellation()
                exercise = run
                try await guide(from: run.start)
            } catch {
                if !Task.isCancelled { pendantFailed() }
            }
        }
    }

    private func pendantFailed() {
        reportStage("pendant_failed")
        discard()
        note = "Couldn’t get a clear sample. Check that your pendant is recording and synced, or use your iPhone."
        stage = .prompt
    }

    private func guide(from start: Date) async throws {
        stage = .recording(start)
        let duration = mode == .wake ? WakeCue.duration : 20
        try await Task.sleep(for: .seconds(max(0, duration - Date.now.timeIntervalSince(start))))
        try Task.checkCancellation()
        stop()
    }

    private func record() {
        cancelPreflight()
        usingPendant = false
        note = nil
        confirmed = false
        stage = .starting
        work = Task {
            do {
                let run = try await DictationCapture.begin(
                    library: sync.library, sync: sync, encoding: .oggOpus, journalURL: nil,
                    capMillis: 20_000, preflight: nil, atLimit: stop, ended: interrupted)
                guard !Task.isCancelled else {
                    do { _ = try await run.finish() } catch {
                        // Cancelled before it was kept: nothing to record about a failed close.
                    }
                    return
                }
                capture = run
                let start = Date.now
                if mode == .wake {
                    try await guide(from: start)
                } else {
                    stage = .recording(start)
                }
            } catch DictationCapture.Failure.denied {
                guard !Task.isCancelled else { return }
                note = "Allow microphone access for Life in iPhone Settings, then try again."
                stage = .denied
            } catch {
                if !Task.isCancelled { interrupted() }
            }
        }
    }

    private func stop() {
        if let exercise {
            let end = mode == .wake ? min(Date.now, exercise.start.addingTimeInterval(WakeCue.duration)) : Date.now
            sampleEnd = end
            work?.cancel()
            stage = .stopping
            work = Task {
                do {
                    let sample = try await exercise.finish(pendant, sync: sync, end: end)
                    try Task.checkCancellation()
                    review(sample)
                } catch {
                    if !Task.isCancelled { pendantFailed() }
                }
            }
            return
        }
        guard let run = capture else { return }
        capture = nil
        work?.cancel()
        stage = .stopping
        work = Task {
            let sample: Data?
            do { sample = try await run.finish() } catch { sample = nil }
            guard !Task.isCancelled else { return }
            guard let sample, !sample.isEmpty, sample.count <= 1_048_576 else { interrupted(); return }
            review(sample)
        }
    }

    private func review(_ sample: Data) {
        note = nil
        confirmed = false
        stage = .review(sample)
    }

    private func listen(_ sample: Data) {
        stopPlayback()
        note = nil
        preview = Task {
            let started = await playback.playVoiceSample(sample, id: playbackID)
            if !started && !Task.isCancelled { note = "Couldn’t play the sample. Try recording again." }
        }
    }

    private func stopPlayback() {
        preview?.cancel()
        preview = nil
        if playback.playingID == playbackID { playback.stop() }
    }

    private func save(_ sample: Data, enableOnSave: Bool) {
        guard confirmed, let client, sync.pairedServerID == server else { return }
        stopPlayback()
        stage = .saving
        note = nil
        work = Task {
            do {
                if usingPendant {
                    guard let exercise, let sampleEnd, sampleEnd > exercise.start,
                        try await exercise.allowed(
                            pendant, sync: sync,
                            range: CaptureInstant(exercise.start)..<CaptureInstant(sampleEnd))
                    else { pendantFailed(); return }
                }
                if mode == .wake {
                    let status = try await client.saveWakeSeed(sample)
                    guard !Task.isCancelled else { return }
                    wakeSeeds = status
                    applyWake(status)
                } else {
                    let status = try await client.saveOwnerVoice(sample)
                    guard !Task.isCancelled else { return }
                    await apply(status, ticket: sync.voiceChecks.begin(), sample: sample, enableOnSave: enableOnSave)
                }
            } catch {
                if !Task.isCancelled {
                    reportStage("save_failed")
                    fail("Couldn’t confirm the save. Check again before recording another sample.")
                }
            }
        }
    }

    private func startEnableFeedback() {
        work = Task { await enableFeedback() }
    }

    private func refreshPermissionsIfNeeded() {
        guard feedbackEnabled, pendant.hasKnownPendant else { return }
        Task { await onboarding.permissions.refresh() }
    }

    private func enableFeedback() async {
        guard !Task.isCancelled, sync.pairedServerID == server else { return }
        stage = .enablingFeedback
        let failure = await life.enableHeyLife()
        guard !Task.isCancelled, sync.pairedServerID == server else { return }
        note = failure
        reportStage(failure == nil ? "enabled" : "enable_failed")
        feedbackEnabled = failure == nil
        if feedbackEnabled { sync.run() }
        enterReadyState()
    }

    private func enterWakeMode() {
        discard()
        mode = .wake
        note = nil
        prompt()
    }

    private func applyWake(_ status: WakeSeedStatus) {
        switch status.state {
        case .ready:
            stage = .wakeReady
        case .needed, .retry:
            reportStage("retry")
            discard()
            prompt()
            note = "Try again in a quiet place. Say “Hey Life” once at each prompt."
        case .unavailable:
            reportStage("unavailable")
            enterReadyState()
        case .unknown:
            fail("Update Life on your iPhone and computer to teach “Hey Life”.")
        }
    }

    private func apply(
        _ status: OwnerVoiceStatus, ticket: Int, sample: Data? = nil, enableOnSave: Bool = false
    ) async {
        guard sync.pairedServerID == server else { return }
        voiceStatus = status
        if status.state == .ready || status.state == .needed {
            sync.voiceChecks.resolve(ticket, hasProfile: status.state == .ready, isThin: status.isThin)
        }
        switch status.state {
        case .ready:
            if sample != nil { reportStage("profile_saved") }
            checkingPractice = true
            candidates = []
            checkingCandidates = status.isThin
            if enableOnSave {
                await enableFeedback()
            } else {
                feedbackEnabled = sync.feed.switches?.heyLife == true
                enterReadyState()
                if recordsAtOnce, !hasOpenedRecording, sample == nil, status.canRecord {
                    hasOpenedRecording = true
                    startAddingPendantSample()
                }
            }
            guard !Task.isCancelled, sync.pairedServerID == server else { return }
            if status.isThin, let client {
                let fetched = await loadCandidates(using: client)
                guard !Task.isCancelled, sync.pairedServerID == server else { return }
                candidates = fetched
                checkingCandidates = false
            }
            let seeds: WakeSeedStatus?
            do { seeds = try await client?.readWakeSeeds() } catch { seeds = nil }
            guard !Task.isCancelled else { return }
            wakeSeeds = seeds
            checkingPractice = false
        case .needed, .retry:
            discard()
            mode = .voice
            prompt()
            if sample != nil || status.state == .retry {
                reportStage("retry")
                note = "Read the whole phrase alone. Life needs at least eight seconds of clear speech."
            }
        case .busy:
            reportStage("busy")
            let message = "Your computer is busy. Try again in a moment."
            if let sample { stage = .review(sample); note = message } else { fail(message) }
        case .unavailable:
            candidates = []
            checkingCandidates = false
            reportStage("unavailable")
            fail(status.unavailableLine)
        case .unknown: fail("Update Life on your iPhone and computer to set up your voice.")
        }
    }

    private func loadCandidates(using client: ServerClient) async -> [OwnerVoiceCandidate] {
        await loadOwnerVoiceCandidates(missedWakes: missedWakes ?? LiveMissedWakeTurns(api: life.api)) { turns in
            try await client.ownerVoiceCandidates(turns: turns)
        }
    }

    private func fail(_ message: String) {
        note = message
        stage = .failed
    }

    private func interrupted() {
        reportStage("interrupted")
        discard()
        note = "Recording stopped unexpectedly. Find a quiet spot and try again."
        stage = .prompt
    }

    private func discard() {
        cancelPreflight()
        stopPlayback()
        work?.cancel()
        work = nil
        exercise = nil
        sampleEnd = nil
        usingPendant = false
        if let run = capture {
            capture = nil
            Task {
                do { _ = try await run.finish() } catch {
                    // The page already left this sample: a failed close changes nothing shown.
                }
            }
        }
        stage = .checking
        confirmed = false
        liveWake = nil
    }
}

private struct WakeGuide: View {
    let start: Date
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric private var barWidth = Metrics.chip
    @ScaledMetric private var barHeight = Metrics.Spacing.xs

    var body: some View {
        TimelineView(.periodic(from: start, by: 1)) { context in
            let cue = WakeCue(start: start, now: context.date)
            switch cue {
            case .speak(let turn), .pause(let turn):
                let speaking = cue == .speak(turn)
                VStack(spacing: Metrics.Spacing.l) {
                    Text(speaking ? "“Hey Life”" : "Pause")
                        .font(.onboardingTitle)
                        .foregroundStyle(speaking ? Palette.fg : Palette.muted)
                        .scaleEffect(reduceMotion || speaking ? 1 : 0.94)
                    HStack {
                        ForEach(1...3, id: \.self) { index in
                            Capsule().fill(index <= turn ? Palette.ai : Palette.muted.opacity(0.2))
                                .frame(width: barWidth, height: barHeight)
                        }
                    }
                    Text("\(turn) of 3").font(.line).monospacedDigit()
                }
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.22), value: cue)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.updatesFrequently)
            case .finished:
                ProgressView("Finishing recording…")
            }
        }
    }
}
