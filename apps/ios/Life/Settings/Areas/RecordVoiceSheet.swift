import FieldDictation
import LifeNavigation
import LifeOnboarding
import LifeTransport
import LifeUI
import ServerAPI
import SwiftUI

/// One sample of his voice, read aloud to this iPhone, checked by him, then learned from by his computer.
struct RecordVoiceSheet: View {
    /// What his computer said of his voice when he opened it; nil: it hasn't.
    let known: OwnerVoiceStatus?
    /// What it says once it learned from this one.
    let saved: (OwnerVoiceStatus) -> Void
    let close: () -> Void
    @Environment(LifeReachability.self) private var reachability
    @Environment(SyncStore.self) private var sync
    @Environment(PlaybackStore.self) private var playback
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.scenePhase) private var scene
    @State private var recorder = VoiceSampleRecorder()
    @State private var clipPlay = ClipPlay()
    @State private var reports = PhoneReport.Screen()

    var body: some View {
        RecordVoiceLook(
            recorder: recorder, known: known, isAway: reachability.isOutOfReach,
            isPlaying: playback.playingID == recorder.playbackID, isLoading: clipPlay.isLoading,
            heard: { playback.heardPosition },
            actions: .init(
                record: record, stop: recorder.stopOrCancel, play: play, save: save, openUpdates: door.openUpdates,
                close: close)
        )
        .sheetScroll { SheetHeader(close: close) }
        .fittedSheet()
        .onChange(of: recorder.phase.reportName) { _, name in if let name { report(name) } }
        .onChange(of: scene) { _, now in
            if now == .background, recorder.isRecording { recorder.interrupted() }
        }
        .onDisappear {
            hush()
            recorder.discard()
        }
    }

    /// The microphone takes the audio: whatever plays ends first.
    private func record() {
        hush()
        playback.stop()
        recorder.start(sync)
    }

    private func play(_ sample: Data) {
        guard !clipPlay.isLoading else { return }
        let id = recorder.playbackID
        guard playback.playingID != id else {
            playback.stop()
            return
        }
        clipPlay.start(id, play: { await playback.playVoiceSample(sample, id: id) }, failed: recorder.couldNotPlay)
    }

    /// What this sheet plays ends, a sample still on its way too.
    private func hush() {
        if let id = clipPlay.cancel(), playback.playingID == id { playback.stop() }
    }

    private func save(_ sample: Data) {
        hush()
        recorder.save(sample) { sample in
            let reply: OwnerVoiceStatus
            do {
                guard let client = sync.client else { throw ServerClient.ClientError.notPaired }
                reply = try await client.saveOwnerVoice(sample)
            } catch {
                if !Task.isCancelled { report("save_failed") }
                throw error
            }
            guard !Task.isCancelled else { return reply }
            if reply.state == .ready {
                report("profile_saved")
                sync.keepVoice(reply, sync.voiceChecks.begin())
                saved(reply)
            } else {
                report(reply.state == .busy ? "busy" : "retry")
            }
            return reply
        }
    }

    private func report(_ state: String) {
        guard let report = reports.voice(state, practice: false) else { return }
        onboarding.reporter.send(report)
    }
}

/// How recording a sample looks, whatever records it.
struct RecordVoiceLook: View {
    struct Actions {
        var record: () -> Void = { /* made up */  }
        /// Stop, or Cancel while it is too short.
        var stop: () -> Void = { /* made up */  }
        /// Plays the sample, or stops it.
        var play: (Data) -> Void = { _ in /* made up */ }
        var save: (Data) -> Void = { _ in /* made up */ }
        var openUpdates: () -> Void = { /* made up */  }
        var close: () -> Void = { /* made up */  }
    }

    let recorder: VoiceSampleRecorder
    let known: OwnerVoiceStatus?
    /// His computer is out of reach.
    let isAway: Bool
    var isPlaying = false
    var isLoading = false
    /// How far the player is in the sample, in seconds.
    var heard: () -> Double = { 0 }
    var actions = Actions()

    private static let steps = [
        "Read a few lines aloud", "Check that only you are speaking", "Life knows your voice",
    ]

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            switch recorder.phase {
            case .idle: start
            case .opening: reading(button: "Opening the microphone", isBusy: true)
            case .listening(let since):
                TimelineView(.explicit([since.addingTimeInterval(VoiceSampleLength.enough)])) { context in
                    let isEnough = VoiceSampleLength.isEnough(context.date.timeIntervalSince(since))
                    reading(since: since, button: isEnough ? "Stop" : "Cancel")
                }
            case .closing: reading(button: "Finishing", isBusy: true)
            case .review(let sample): review(sample)
            case .saving:
                stage(
                    title: "Saving", lead: "Your computer is learning your voice.", lines: lines(done: 2),
                    button: "Saving", isBusy: true
                ) { /* its own spinner */  }
            case .refused:
                stage(
                    title: "Life can’t hear you", lead: DestinationCopy.microphoneOff,
                    button: DestinationCopy.openSettings
                ) { openAppSettings(at: .microphone) }
            case .unclear:
                stage(
                    title: "That wasn’t clear enough",
                    lead: "Nothing was saved. Try somewhere quieter, a little closer.", button: "Record again",
                    act: actions.record)
            case .kept(let status): kept(status)
            case .needsUpdate(let why):
                stage(title: "Update Life first", lead: why, button: PhoneCopy.openUpdates, act: actions.openUpdates)
            }
        }
        .motion(Motion.standard, value: recorder.phase)
        .haptic(.success, trigger: isKept) { _, isKept in isKept }
    }

    private var isKept: Bool { if case .kept = recorder.phase { true } else { false } }

    // MARK: The stages

    private var start: some View {
        SetupStage(
            title: (known?.samples ?? 0) > 0 ? "Record another sample" : "Teach Life your voice",
            lead:
                "Then it knows which words in a recording are yours. It takes 20 seconds, somewhere quiet.",
            lines: lines(done: 0), failure: isAway ? "Can’t reach your computer." : recorder.note, button: "Start",
            canAct: !isAway, id: Self.id, act: actions.record
        ) { rays }
    }

    private func reading(since: Date? = nil, button: String, isBusy: Bool = false) -> some View {
        SetupStage(
            title: "Read this aloud", lead: "At least 10 seconds, 20 at most.", button: button, isBusy: isBusy,
            id: Self.id, act: actions.stop
        ) {
            rays
        } extra: {
            VStack(spacing: Metrics.Spacing.m) {
                Text(VoiceRecognitionWords.lines).font(.onboardingLead).foregroundStyle(Palette.fg)
                    .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                TimeLeftBar(since: since)
            }
        }
    }

    @ViewBuilder private func review(_ sample: Data) -> some View {
        SetupStage(
            title: "Is that just you?", lead: "Listen for other voices.",
            failure: isAway ? "Your computer is out of reach. Stay here to keep your recording." : recorder.note,
            button: "Only my voice, save it", canAct: !isAway, id: Self.id, act: { actions.save(sample) }
        ) {
            rays
        } extra: {
            Button(isPlaying ? "Stop" : "Play the sample") { actions.play(sample) }
                .buttonStyle(.pill(.quiet, isBusy: isLoading))
        }
        Button("Record again", action: actions.record).buttonStyle(.pill(.quiet))
        SettingsNoteLine(text: "Your computer keeps what your voice sounds like, and deletes the clip.")
    }

    @ViewBuilder private func kept(_ status: OwnerVoiceStatus) -> some View {
        let words = VoiceRecognitionWords.saved(status)
        stage(title: words.title, lead: words.detail, button: "Done", act: actions.close)
        if status.isConfirmed != true, status.canRecord {
            Button("Record another sample", action: actions.record).buttonStyle(.pill(.quiet))
        }
    }

    private func stage(
        title: String, lead: String, lines: [FinishLine] = [], button: String, isBusy: Bool = false,
        act: @escaping () -> Void
    ) -> some View {
        SetupStage(
            title: title, lead: lead, lines: lines, button: button, isBusy: isBusy, id: Self.id, act: act
        ) { rays }
    }

    private static let id = "voice.record.act"

    private func lines(done: Int) -> [FinishLine] {
        Self.steps.enumerated().map { index, words in
            FinishLine(words, index < done ? .done : index == done ? .now : .next)
        }
    }

    // MARK: The rays

    private var rays: some View {
        VoiceRing(samples: raysDrawn, sound: sound) { scale in
            Glyph(.mic, size: Metrics.VoiceRays.keyGlyph * scale).foregroundStyle(Palette.fg)
                .frame(width: Metrics.VoiceRays.key * scale, height: Metrics.VoiceRays.key * scale)
                .background(Palette.tint, in: .circle)
        }
        .frame(width: Metrics.VoiceRays.picture, height: Metrics.VoiceRays.picture)
        .scaleEffect(Metrics.Settings.sampleRays / Metrics.VoiceRays.picture)
        .frame(width: Metrics.Settings.sampleRays, height: Metrics.Settings.sampleRays)
        .accessibilityHidden(true)
    }

    /// While a sound moves them every ray is one of his voice; at rest one for each sample his computer holds.
    private var raysDrawn: Int? {
        if case .kept(let status) = recorder.phase { return status.samples }
        return sound == nil ? known?.samples : VoiceRays.places
    }

    private var sound: VoiceRingSound? {
        switch recorder.phase {
        case .listening(let since):
            .init(trace: { recorder.trace }, seconds: { $0.timeIntervalSince(since) - SoundTrace.every })
        case .review where isPlaying: .init(trace: { recorder.trace }, seconds: { _ in heard() })
        default: nil
        }
    }
}

/// The sample's 20 seconds running out; full until it listens.
private struct TimeLeftBar: View {
    let since: Date?

    var body: some View {
        // Life's own bar: the system's progress view is a loading look.
        TimelineView(.animation(paused: since == nil)) { context in
            let gone = since.map { context.date.timeIntervalSince($0) / VoiceSampleLength.most } ?? 0
            Rectangle().fill(Palette.fg)
                .scaleEffect(x: min(max(1 - gone, 0), 1), anchor: .leading)
                .frame(height: Metrics.Settings.sampleBarHeight)
                .background(Palette.tint)
                .clipShape(.capsule)
        }
        .frame(maxWidth: Metrics.Settings.sampleBar)
        .accessibilityHidden(true)
    }
}

#if DEBUG
    private struct RecordSample: View {
        var phase = VoiceSampleRecorder.Phase.idle
        var note: String?
        var samples = 0
        var isAway = false

        /// A made-up voice, long enough for any preview.
        private static let sound = SoundTrace(
            words: (0..<60).map { [Int64($0) * 420, Int64($0) * 420 + 260 + Int64($0 % 5) * 30, 4] })

        var body: some View {
            ScrollView {
                RecordVoiceLook(
                    recorder: VoiceSampleRecorder(phase: phase, note: note, trace: Self.sound),
                    known: OwnerVoiceStatus(state: samples > 0 ? .ready : .needed, exemplars: samples), isAway: isAway
                )
                .padding(Metrics.gutter)
            }
            .background(Palette.raised)
        }
    }

    #Preview("Record: start") { RecordSample() }
    #Preview("Record: another one, dark") { RecordSample(samples: 24).preferredColorScheme(.dark) }
    #Preview("Record: out of reach") { RecordSample(isAway: true) }
    #Preview("Record: stopped") {
        RecordSample(note: "Recording stopped unexpectedly. Find a quiet spot and try again.")
    }
    #Preview("Record: opening") { RecordSample(phase: .opening) }
    #Preview("Record: listening") { RecordSample(phase: .listening(since: .now)) }
    #Preview("Record: listening, dark") {
        RecordSample(phase: .listening(since: .now)).preferredColorScheme(.dark)
    }
    #Preview("Record: is that just you") { RecordSample(phase: .review(Data([0]))) }
    #Preview("Record: not confirmed") {
        RecordSample(
            phase: .review(Data([0])), note: "Your computer didn’t confirm it. Your recording is still here.")
    }
    #Preview("Record: check, out of reach") { RecordSample(phase: .review(Data([0])), isAway: true) }
    #Preview("Record: saving") { RecordSample(phase: .saving(Data([0]))) }
    #Preview("Record: no microphone") { RecordSample(phase: .refused) }
    #Preview("Record: unclear") { RecordSample(phase: .unclear) }
    #Preview("Record: older app") {
        RecordSample(phase: .needsUpdate("Update Life on this device to set up your voice."))
    }
    #Preview("Record: saved, more to go") {
        RecordSample(phase: .kept(OwnerVoiceStatus(state: .ready, exemplars: 1)))
    }
    #Preview("Record: done") { RecordSample(phase: .kept(OwnerVoiceStatus(state: .ready, exemplars: 24))) }
    #Preview("Record: largest text") {
        RecordSample(phase: .listening(since: .now)).dynamicTypeSize(.accessibility5)
    }
#endif
