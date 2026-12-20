import CaptureTypes
import CryptoKit
import LifeNavigation
import Timeline
import LifeUI
import ServerAPI
import SwiftUI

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
    let offer: VoiceInvitation
    let isOnboarding: Bool
    @Environment(SyncStore.self) private var sync
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scene
    @State private var status: OwnerVoiceState.Invitation?
    @State private var skipped = false

    private var isOpen: Bool {
        door.modals.contains { if case .settings(.ownerVoice) = $0.what { true } else { false } }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if !skipped && !isOpen && status == .offer && sync.voiceChecks.hasProfile == false {
                Text("Help Life recognize your voice").font(.heading)
                Text(
                    offer.hasPendant
                        ? "Read a short phrase with your pendant or iPhone so Life can recognize you."
                        : "Read one short phrase. You can also do this later in Settings."
                )
                .font(.line).foregroundStyle(Palette.muted)
                HStack {
                    Button("Set up") {
                        status = nil
                        door.open(.settings(.ownerVoice))
                    }.buttonStyle(.pill(.filled, size: .row))
                    Button(UICopy.skip) { skipInvitation() }.buttonStyle(.pill(.quiet, size: .row))
                }
            } else if isOnboarding && !skipped && !isOpen && status == .waiting && sync.voiceChecks.hasProfile != true {
                Text("Voice setup isn’t ready yet. You can continue and check Settings › Your voice later.")
                    .font(.line).foregroundStyle(Palette.muted)
            }
        }
        .onAppear { skipped = VoiceSetupSkipped.isSkipped(server: offer.dismissalID) }
        .task(id: scene == .active && !skipped && !isOpen) { await pollOwnerVoiceNeeded() }
    }

    private func skipInvitation() {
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
            let state: OwnerVoiceState?
            if let client = sync.client {
                do { state = try await client.readOwnerVoice() } catch { state = nil }
            } else {
                state = nil
            }
            guard !Task.isCancelled, sync.pairedServerID == offer.server else { return }
            if state == .ready || state == .needed {
                sync.voiceChecks.resolve(ticket, hasProfile: state == .ready)
            }
            status = OwnerVoiceState.Invitation(state, skipped: skipped)
            if status != .waiting { return }
        }
    }
}

struct OwnerVoicePage: View {
    @Environment(SyncStore.self) private var sync

    var body: some View {
        Group {
            if let server = sync.pairedServerID {
                OwnerVoiceSetup(server: server).id(server)
            } else {
                SettingsScroll { Text("Pair this iPhone with your computer first.") }
            }
        }.navigationTitle("Your voice")
    }
}

private struct OwnerVoiceSetup: View {
    let server: String
    @Environment(SyncStore.self) private var sync
    @Environment(CaptureStore.self) private var pendant
    @Environment(LifeStore.self) private var life
    @State private var preflight: VoicePreflight?
    @State private var warming: Task<Void, Never>?
    @State private var exercise: PendantExercise?
    @State private var sampleEnd: Date?
    @State private var usingPendant = false
    @Environment(PlaybackStore.self) private var playback
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scene
    @State private var client: ServerClient?
    @State private var capture: DictationCapture?
    @State private var work: Task<Void, Never>?
    @State private var preview: Task<Void, Never>?
    @State private var playbackID = UUID().uuidString
    @State private var confirmed = false
    @State private var note: String?
    @State private var mode = Mode.voice
    @State private var wakeSeeds: WakeSeedStatus?
    @State private var stage = Stage.checking

    private enum Mode { case voice, wake }

    private enum Stage {
        case checking, prompt, starting, recording(Date), stopping, review(Data), saving, ready, wakeIntro, wakeReady,
            denied, failed
    }

    var body: some View {
        SettingsScroll {
            VStack(spacing: Metrics.Spacing.l) {
                if case .ready = stage {
                    Glyph(.tick).foregroundStyle(Palette.ok)
                    Text("Your voice is set up").font(.onboardingTitle)
                    Button("Done") { dismiss() }.buttonStyle(.pill(.filled))
                    if wakeSeeds == nil {
                        Text("Couldn’t check “Hey Life” setup.").font(.line).foregroundStyle(Palette.muted)
                        Button("Check again") { check() }.buttonStyle(.pill(.quiet))
                    } else if let wakeSeeds, wakeSeeds.state == .needed || wakeSeeds.state == .ready {
                        Button(wakeSeeds.state == .ready ? "Add “Hey Life” sample" : "Teach “Hey Life”") {
                            enterWakeMode()
                        }.buttonStyle(.pill(.quiet))
                    }
                } else if case .wakeIntro = stage {
                    Glyph(.tick).foregroundStyle(Palette.ok)
                    Text("Your voice is set up").font(.onboardingTitle)
                    Text(
                        "You can already say “Hey Life” and ask a question. Life can pick it up later during transcription. For faster feedback, teach your iPhone how you say it."
                    )
                    .font(.onboardingLead).foregroundStyle(Palette.muted)
                    Button("Teach “Hey Life”") { enterWakeMode() }.buttonStyle(.pill(.filled))
                    Button("Skip for now") { dismiss() }.buttonStyle(.pill(.quiet))
                } else if case .wakeReady = stage {
                    Glyph(.tick).foregroundStyle(Palette.ok)
                    Text("“Hey Life” sample saved").font(.onboardingTitle)
                    Text(
                        note
                            ?? "With detection on, your iPhone can notify you when it hears “Hey Life”. Keep your pendant connected and allow notifications."
                    )
                    .font(.onboardingLead).foregroundStyle(Palette.muted)
                    if pendant.hasKnownPendant {
                        if let view = life.settings.value, let setting = view.setting("voice.heyLife"),
                            isVisibleSetting(setting, view: view)
                        {
                            SettingsBlock { LiveSettingRow(setting: setting) }
                        } else {
                            Text("You can change this later in Settings › Pendant.")
                                .font(.line).foregroundStyle(Palette.muted)
                        }
                    }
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
                            discard(); dismiss()
                        }.buttonStyle(.pill(.quiet))
                    }
                }
            }
            .frame(maxWidth: .infinity)
            .multilineTextAlignment(.center)
            .foregroundStyle(Palette.fg)
        }
        .scrollIndicators(.hidden)
        .onAppear { check() }
        .onDisappear { discard() }
        .onChange(of: scene) { _, phase in
            if phase == .background || (usingPendant && phase != .active) {
                stopPlayback()
                switch stage {
                case .starting, .recording, .stopping: interrupted()
                default: break
                }
            }
        }
    }

    @ViewBuilder private var controls: some View {
        switch stage {
        case .checking: ProgressView("Checking your voice setup…")
        case .prompt, .starting, .recording:
            if mode == .voice {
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
                    ProgressView("Getting your pendant ready…")
                    Text("Wait for the prompt, or use your iPhone now while earlier audio syncs.")
                        .font(.line).foregroundStyle(Palette.muted)
                    Button("Record on iPhone instead") {
                        discard(); record()
                    }.buttonStyle(.pill(.quiet))
                } else {
                    ProgressView("Opening microphone…")
                }
            default:
                Text(
                    mode == .wake
                        ? "Say “Hey Life” once at each of three prompts. Saving turns on faster feedback. If you skip, Life can still hear requests when your computer transcribes them."
                        : "In a quiet place, read this aloud at your usual pace. Tap Stop when you finish."
                )
                .font(.onboardingLead).foregroundStyle(Palette.muted)
                if pendant.hasKnownPendant {
                    Button("Start with pendant") { preparePendant() }.buttonStyle(.pill(.filled))
                    Text(
                        "Wear it as usual. Wait for the prompt. Your pendant records and backs up as usual, even if you cancel."
                    )
                    .font(.line).foregroundStyle(Palette.muted)
                    Button("Record on iPhone instead") { record() }.buttonStyle(.pill(.quiet))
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
                    ? "Your computer will keep this clip for training. Your iPhone will listen for “Hey Life” in pendant audio and give those requests priority."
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
            Button(mode == .wake ? "Save and turn on “Hey Life”" : "Save voice") { save(sample) }
                .buttonStyle(.pill(.filled)).disabled(!confirmed)
            Button("Record again") {
                discard(); note = nil; prompt()
            }.buttonStyle(.pill(.quiet))
        case .saving: ProgressView("Saving…")
        case .denied:
            Button("Open Settings", action: openAppSettings).buttonStyle(.pill(.filled))
            Button("Try again") { record() }.buttonStyle(.pill(.quiet))
        case .failed:
            Button("Check again") { check() }.buttonStyle(.pill(.filled))
        case .ready, .wakeIntro, .wakeReady: EmptyView()
        }
    }

    private func check() {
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
                let state = try await pinned.readOwnerVoice()
                guard !Task.isCancelled else { return }
                await apply(state, ticket: ticket)
            } catch {
                guard !Task.isCancelled else { return }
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
        guard sync.library != nil, sync.macDictatingSince == nil,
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

    private func save(_ sample: Data) {
        guard confirmed, let client, sync.pairedServerID == server else { return }
        let pairing = life.pairedLife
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
                    guard !Task.isCancelled, sync.pairedServerID == server else { return }
                    let enabled = await status.enableAfterSave {
                        guard let pairing, life.pairedLife == pairing else { return false }
                        if life.settings.value == nil { await life.refreshSettings() }
                        guard !Task.isCancelled, sync.pairedServerID == server, life.pairedLife == pairing,
                            let setting = life.settings.value?.setting("voice.heyLife")
                        else { return false }
                        return await life.changeSetting(setting, to: .bool(true), confirmed: false) == nil
                    }
                    guard !Task.isCancelled, sync.pairedServerID == server else { return }
                    if status.state == .ready {
                        if enabled {
                            sync.run()
                        } else {
                            note =
                                "Your sample is saved. Check phone detection in Settings › Pendant. You don’t need to record again."
                        }
                    }
                    wakeSeeds = status
                    applyWake(status)
                } else {
                    let state = try await client.saveOwnerVoice(sample)
                    guard !Task.isCancelled else { return }
                    await apply(state, ticket: sync.voiceChecks.begin(), sample: sample)
                }
            } catch {
                if !Task.isCancelled { fail("Couldn’t confirm the save. Check again before recording another sample.") }
            }
        }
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
            discard()
            prompt()
            note = "Try again in a quiet place. Say “Hey Life” once at each prompt."
        case .unavailable:
            stage = .ready
        case .unknown:
            fail("Update Life on your iPhone and computer to teach “Hey Life”.")
        }
    }

    private func apply(_ state: OwnerVoiceState, ticket: Int, sample: Data? = nil) async {
        guard sync.pairedServerID == server else { return }
        if state == .ready || state == .needed {
            sync.voiceChecks.resolve(ticket, hasProfile: state == .ready)
        }
        switch state {
        case .ready:
            let seeds: WakeSeedStatus?
            do { seeds = try await client?.readWakeSeeds() } catch { seeds = nil }
            guard !Task.isCancelled else { return }
            wakeSeeds = seeds
            // Returning owners can resume at the optional second step without repeating the first.
            if seeds?.state == .needed {
                stage = .wakeIntro
            } else {
                stage = .ready
            }
        case .needed, .retry:
            discard()
            mode = .voice
            prompt()
            if sample != nil || state == .retry {
                note = "Read the whole phrase alone. Life needs at least eight seconds of clear speech."
            }
        case .busy:
            let message = "Your computer is busy. Try again in a moment."
            if let sample { stage = .review(sample); note = message } else { fail(message) }
        case .unavailable: fail("Voice setup needs local speech recognition running on your computer.")
        case .unknown: fail("Update Life on your iPhone and computer to set up your voice.")
        }
    }

    private func fail(_ message: String) {
        note = message
        stage = .failed
    }

    private func interrupted() {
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
    }
}

private struct WakeGuide: View {
    let start: Date
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
                                .frame(width: 32, height: 4)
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
