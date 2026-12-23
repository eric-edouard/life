import CaptureTypes
import Foundation
import LifeNavigation
import LifeReadState
import LifeTransport
import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

extension SyncStore {
    /// Whether Life knows his voice, kept for every screen that says so; nil when his computer didn't answer.
    @discardableResult func readVoice() async -> OwnerVoiceStatus? {
        guard let client, let server = pairedServerID else { return nil }
        let ticket = voiceChecks.begin()
        let status: OwnerVoiceStatus
        do { status = try await client.readOwnerVoice() } catch { return nil }
        guard !Task.isCancelled, pairedServerID == server else { return nil }
        keepVoice(status, ticket)
        return status
    }

    /// What his computer just said of his voice, for every screen that shows it.
    func keepVoice(_ status: OwnerVoiceStatus, _ ticket: Int) {
        guard status.state == .ready || status.state == .needed else { return }
        voiceChecks.resolve(ticket, hasProfile: status.state == .ready, isThin: status.isThin)
    }
}

/// Does Life know his voice: his samples drawn as rays, one clip at a time to say yes or no to, a sample recorded in
/// place, and what uses his voice.
struct VoiceRecognitionPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(SyncStore.self) private var sync
    @Environment(PlaybackStore.self) private var playback
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(Toasts.self) private var toasts
    @Environment(\.scenePhase) private var scene
    @State private var standing = VoiceStanding()
    @State private var clips = VoiceClips()
    @State private var recorder = VoiceSampleRecorder()
    @State private var clipPlay = ClipPlay()
    @State private var isReading = true
    @State private var canPractice = false
    @State private var reports = PhoneReport.Screen()

    var body: some View {
        VoiceRecognitionContent(
            status: standing.status, isReading: isReading, isAway: life.isOutOfReach, canPractice: canPractice,
            clips: clips, recorder: recorder, clipPlay: clipPlay,
            actions: VoiceActions(
                answer: answer, save: save, record: record, forget: forget, readAgain: { Task { await read() } })
        )
        // Read again once his computer is back.
        .task(id: life.isOutOfReach) {
            async let settings: Void = life.refreshSettings()
            await read()
            _ = await settings
        }
        .onChange(of: recorder.phase.reportName) { _, name in if let name { report(name) } }
        .onChange(of: scene) { _, now in
            if now == .background, recorder.isRecording { recorder.interrupted() }
        }
        // Another clip in front, or none: the last one is never heard over it.
        .onChange(of: clips.waiting.first?.id) { if recorder.phase == .idle { hush() } }
        .onChange(of: life.isOutOfReach) { _, isAway in if isAway, recorder.phase == .idle { hush() } }
        .onDisappear { forget() }
    }

    /// What this page plays ends, one still on its way too.
    private func hush() {
        if let id = clipPlay.cancel(), playback.playingID == id { playback.stop() }
    }

    /// The microphone takes the audio: whatever plays ends first.
    private func record() {
        hush()
        playback.stop()
        clips.note = nil
        recorder.start(sync)
    }

    private func forget() {
        hush()
        recorder.discard()
    }

    private func report(_ state: String) {
        guard let report = reports.voice(state, practice: false) else { return }
        onboarding.reporter.send(report)
    }

    private func read() async {
        isReading = standing.status == nil
        let ticket = standing.ask()
        let now = await sync.readVoice()
        guard !Task.isCancelled else { return }
        standing.take(now, asked: ticket)
        isReading = false
        async let found = readClips()
        async let seeds = readWakeSeeds()
        let (read, practice) = await (found, seeds)
        guard !Task.isCancelled else { return }
        canPractice = practice?.state == .needed || practice?.state == .ready
        Motion.animate { clips.take(read) }
    }

    private func readWakeSeeds() async -> WakeSeedStatus? {
        do { return try await sync.client?.readWakeSeeds() } catch { return nil }
    }

    /// Nil when they couldn't be read: never taken for none left.
    private func readClips() async -> [OwnerVoiceCandidate]? {
        guard let client = sync.client else { return nil }
        do {
            let turns = try await LiveMissedWakeTurns(api: life.api).readMissedWakeTurns()
            return try await client.ownerVoiceCandidates(turns: turns).filter(\.isPlayableWithWords)
        } catch { return nil }
    }

    /// "That's me" teaches Life his voice; "Not me" only puts the clip away. A clip Life can't use goes without a word
    /// and without a ray; one his computer never answered for stays, and says so.
    private func answer(_ clip: OwnerVoiceCandidate, isHim: Bool) {
        guard clips.confirming == nil else { return }
        hush()
        clips.note = nil
        guard isHim else {
            Motion.animate { clips.putAway(clip) }
            return
        }
        let notConfirmed = "Your computer didn’t confirm it. Try again."
        guard let client = sync.client else {
            clips.note = notConfirmed
            return
        }
        clips.confirming = clip.id
        Task {
            defer { clips.confirming = nil }
            let reply: OwnerVoiceConfirmation
            do {
                reply = try await client.confirmOwnerVoice(
                    jobId: clip.jobId, turnIndex: clip.turnIndex, start: clip.start, end: clip.end)
            } catch {
                Motion.animate { clips.note = notConfirmed }
                return
            }
            if reply.state == .added {
                let ticket = standing.ask()
                added(await sync.readVoice(), asked: ticket)
            }
            Motion.animate { clips.putAway(clip) }
        }
    }

    private func save(_ sample: Data) {
        guard let client = sync.client else { return }
        hush()
        recorder.save(sample) { sample in
            let reply: OwnerVoiceStatus
            do { reply = try await client.saveOwnerVoice(sample) } catch {
                if !Task.isCancelled { report("save_failed") }
                throw error
            }
            guard !Task.isCancelled else { return reply }
            if reply.state == .ready {
                report("profile_saved")
                sync.keepVoice(reply, sync.voiceChecks.begin())
                added(reply, asked: standing.ask())
            } else {
                report(reply.state == .busy ? "busy" : "retry")
            }
            return reply
        }
    }

    /// The ray comes only with his computer's own new count.
    private func added(_ now: OwnerVoiceStatus?, asked ticket: Int) {
        standing.take(now, asked: ticket)
        toasts.post(
            Toast(mark: .tick, isDone: true, title: "Added to your voice"), about: .notice("voice"), stay: .seconds(3))
    }
}

/// The clips he hasn't answered, first one first.
struct VoiceClips {
    var waiting: [OwnerVoiceCandidate] = []
    /// His computer said which there are; false until then, and when it couldn't.
    var hasLooked = false
    /// The clip whose "That's me" is on its way.
    var confirming: String?
    /// Why the last "That's me" didn't work.
    var note: String?
    /// Answered on this visit: a second read of the page never brings one back.
    private var answered: Set<String> = []

    init(waiting: [OwnerVoiceCandidate] = [], hasLooked: Bool = false, confirming: String? = nil) {
        (self.waiting, self.hasLooked, self.confirming) = (waiting, hasLooked, confirming)
    }

    mutating func take(_ read: [OwnerVoiceCandidate]?) {
        hasLooked = read != nil
        if let read { waiting = read.filter { !answered.contains($0.id) } }
    }

    mutating func putAway(_ clip: OwnerVoiceCandidate) {
        answered.insert(clip.id)
        waiting.removeAll { $0.id == clip.id }
    }
}

/// What he can do on the page.
private struct VoiceActions {
    var answer: (OwnerVoiceCandidate, Bool) -> Void = { _, _ in /* made up */ }
    var save: (Data) -> Void = { _ in /* made up */ }
    var record: () -> Void = { /* made up */  }
    /// The recording goes, and what plays ends.
    var forget: () -> Void = { /* made up */  }
    var readAgain: () -> Void = { /* made up */  }
}

private struct VoiceRecognitionContent: View {
    /// Nil: his computer hasn't said.
    let status: OwnerVoiceStatus?
    let isReading: Bool
    let isAway: Bool
    let canPractice: Bool
    let clips: VoiceClips
    let recorder: VoiceSampleRecorder
    let clipPlay: ClipPlay
    let actions: VoiceActions

    var body: some View {
        PicturePage(
            title: "Voice recognition", subtitle: VoiceRecognitionWords.subtitle(status, isReading: isReading)
        ) {
            VoicePicture(
                status: status, isReading: isReading, isAway: isAway, clips: clips, recorder: recorder,
                clipPlay: clipPlay, actions: actions)
        } choices: {
            VoiceChoices(
                status: status, isReading: isReading, isAway: isAway, canPractice: canPractice, recorder: recorder,
                actions: actions)
        }
    }
}

/// The rays around their round key, the words under them, and the answer they ask for.
private struct VoicePicture: View {
    let status: OwnerVoiceStatus?
    let isReading: Bool
    /// His computer is out of reach.
    let isAway: Bool
    let clips: VoiceClips
    let recorder: VoiceSampleRecorder
    let clipPlay: ClipPlay
    let actions: VoiceActions
    @Environment(PlaybackStore.self) private var playback

    /// What the picture is about now.
    private enum Moment {
        case recording(since: Date?), review(Data, isSaving: Bool), refused, away, clip(OwnerVoiceCandidate), standing
    }

    private var moment: Moment {
        switch recorder.phase {
        case .opening, .closing: .recording(since: nil)
        case .listening(let start): .recording(since: start)
        case .review(let sample): .review(sample, isSaving: false)
        case .saving(let sample): .review(sample, isSaving: true)
        case .refused: .refused
        case .idle:
            if isAway { .away } else if let clip = clips.waiting.first { .clip(clip) } else { .standing }
        }
    }

    var body: some View {
        let moment = moment
        VStack(spacing: Metrics.Spacing.l) {
            VoiceRing(samples: status?.samples, sound: sound(in: moment)) { scale in
                key(in: moment).environment(\.voiceKeyScale, scale)
            }
            words(in: moment)
                .frame(maxWidth: .infinity)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            answers(in: moment)
        }
        .haptic(.success, trigger: status?.samples) { old, new in
            if let old, let new { new > old } else { false }
        }
    }

    // MARK: The sound

    private func playingID(in moment: Moment) -> String? {
        switch moment {
        case .clip(let clip): clip.source?.playbackID
        case .review: recorder.playbackID
        case .recording, .refused, .away, .standing: nil
        }
    }

    private func isPlaying(in moment: Moment) -> Bool {
        playingID(in: moment).map { playback.playingID == $0 } ?? false
    }

    private func sound(in moment: Moment) -> VoiceRingSound? {
        switch moment {
        case .recording(let since?):
            return .init(trace: { recorder.trace }, seconds: { $0.timeIntervalSince(since) - SoundTrace.every })
        case .review where isPlaying(in: moment):
            return .init(trace: { recorder.trace }, seconds: { _ in playback.heardPosition })
        case .clip(let clip) where isPlaying(in: moment):
            guard let source = clip.source else { return nil }
            let trace = SoundTrace(words: source.words ?? [])
            return .init(trace: { trace }, seconds: { _ in playback.heardPosition - source.start })
        default: return nil
        }
    }

    // MARK: The round key

    @ViewBuilder private func key(in moment: Moment) -> some View {
        switch moment {
        case .recording(let since):
            if let since {
                TimelineView(.explicit([since.addingTimeInterval(VoiceSampleLength.enough)])) { context in
                    let isEnough = VoiceSampleLength.isEnough(context.date.timeIntervalSince(since))
                    RoundVoiceKey(
                        label: isEnough ? "Stop recording" : "Cancel", mark: isEnough ? .stop : .close,
                        isDisabled: false, action: recorder.stopOrCancel)
                }
            } else {
                let isClosing = recorder.phase == .closing
                RoundVoiceKey(
                    label: isClosing ? "Finishing" : "Cancel", mark: nil, isDisabled: isClosing,
                    action: recorder.stopOrCancel)
            }
        case .review(let sample, let isSaving):
            playKey(in: moment, label: "Play your recording", isDisabled: isSaving) { hear(sample) }
        case .clip(let clip):
            playKey(in: moment, label: "Play this clip", isDisabled: clips.confirming != nil) { hear(clip) }
        case .refused, .away, .standing:
            RoundVoiceKey(label: "Record your voice", mark: .mic, isDisabled: !canRecord, action: actions.record)
        }
    }

    private var canRecord: Bool { !isAway && status?.isConfirmed != nil && status?.canRecord == true }

    private func playKey(
        in moment: Moment, label: String, isDisabled: Bool, play: @escaping () -> Void
    ) -> RoundVoiceKey {
        let isOn = isPlaying(in: moment)
        return RoundVoiceKey(
            label: isOn ? "Stop" : label, mark: clipPlay.isLoading ? nil : isOn ? .pause : .play, isDisabled: isDisabled
        ) { isOn ? playback.stop() : play() }
    }

    private func hear(_ clip: OwnerVoiceCandidate) {
        guard let source = clip.source, !clipPlay.isLoading else { return }
        clipPlay.start(source.playbackID, play: { await playback.play(source, at: 0, id: source.playbackID) })
    }

    private func hear(_ sample: Data) {
        guard !clipPlay.isLoading else { return }
        let id = recorder.playbackID
        clipPlay.start(id, play: { await playback.playVoiceSample(sample, id: id) }, failed: recorder.couldNotPlay)
    }

    // MARK: The words

    @ViewBuilder private func words(in moment: Moment) -> some View {
        switch moment {
        case .recording(let since):
            let isFirst = status?.samples == 0
            VoiceWords(title: isFirst ? "Read this aloud" : "Say anything") {
                if isFirst { Text(VoiceRecognitionWords.lines).font(.onboardingLead).foregroundStyle(Palette.fg) }
                if let since {
                    TimelineView(.periodic(from: since, by: 1)) { context in
                        Text(VoiceSampleLength.line(after: context.date.timeIntervalSince(since))).monospacedDigit()
                    }
                } else {
                    Text(recorder.phase == .closing ? "Finishing" : "Opening the microphone")
                }
            }
        case .review(_, let isSaving):
            VoiceWords(title: "Is that just you?") {
                if isSaving {
                    Text("Your computer is learning from it")
                } else if isAway {
                    Text("Your computer is out of reach. Stay here to keep your recording.")
                } else {
                    Text(recorder.note ?? "Your computer learns from it, then deletes it.")
                }
            }
        case .refused:
            VoiceWords(title: "The microphone is off") { Text("Allow it for Life in iPhone Settings.") }
        case .away:
            VoiceWords(title: "Can’t reach your computer") { Text("Life keeps what it knows of your voice there.") }
        case .clip(let clip):
            VoiceClipWords(clip: clip, isPlaying: isPlaying(in: moment), left: clips.waiting.count)
            if let note = clips.note ?? recorder.note { VoiceNoteLine(text: note) }
        case .standing:
            if isReading {
                Spinner().frame(minHeight: Metrics.Settings.row)
            } else {
                let standing = VoiceRecognitionWords.standing(status, hasLooked: clips.hasLooked)
                VoiceWords(title: standing.title) {
                    if let detail = recorder.note ?? standing.detail { Text(detail) }
                }
            }
        }
    }

    // MARK: The answers

    @ViewBuilder private func answers(in moment: Moment) -> some View {
        switch moment {
        case .clip(let clip):
            let isBusy = clips.confirming == clip.id
            VoiceAnswers {
                Button("Not me") { actions.answer(clip, false) }
                    .buttonStyle(.pill(.quiet)).disabled(isBusy)
                    .accessibilityHint("Puts this clip away")
                Button("That’s me") { actions.answer(clip, true) }
                    .buttonStyle(.pill(.filled, isBusy: isBusy))
                    .accessibilityHint("Teaches Life this is your voice")
            }
        case .review(let sample, let isSaving):
            VoiceAnswers {
                Button("Record again", action: actions.record)
                    .buttonStyle(.pill(.quiet)).disabled(isSaving)
                Button("That’s me") { actions.save(sample) }
                    .buttonStyle(.pill(.filled, isBusy: isSaving))
                    .disabled(isAway && !isSaving)
            }
        case .refused:
            VoiceAnswers {
                Button("Not now") { recorder.discard() }.buttonStyle(.pill(.quiet))
                Button("Open Settings", action: openAppSettings).buttonStyle(.pill(.filled))
            }
        case .recording, .away, .standing: EmptyView()
        }
    }
}

extension EnvironmentValues {
    /// How much larger the rays are drawn than usual: their key follows.
    @Entry fileprivate var voiceKeyScale: CGFloat = 1
}

/// The round glass key in the middle of the rays; a spinner while `mark` is nil.
private struct RoundVoiceKey: View {
    let label: String
    let mark: Glyph.Mark?
    let isDisabled: Bool
    let action: () -> Void
    @Environment(\.voiceKeyScale) private var scale

    var body: some View {
        Button(action: action) {
            Group {
                if let mark { Glyph(mark, size: Metrics.VoiceRays.keyGlyph * scale) } else { Spinner() }
            }
            .foregroundStyle(Palette.fg)
            // Dimmed inside the glass: a faded glass loses its material.
            .opacity(isDisabled ? Metrics.Opacity.dim : 1)
            .frame(width: Metrics.VoiceRays.key * scale, height: Metrics.VoiceRays.key * scale)
            .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .glassEffect(.control.interactive(!isDisabled), in: .circle)
        .disabled(isDisabled)
        .accessibilityLabel(label)
    }
}

/// One line, and a quieter one under it.
private struct VoiceWords<Detail: View>: View {
    let title: String
    @ViewBuilder let detail: Detail

    var body: some View {
        VStack(spacing: Metrics.Spacing.xs) {
            Text(title).font(.settingsFigure).foregroundStyle(Palette.fg)
            detail.font(.line).foregroundStyle(Palette.muted)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct VoiceNoteLine: View {
    let text: String

    var body: some View { Text(text).font(.line).foregroundStyle(Palette.flag) }
}

/// What the clip says, its words lit as they are heard, and how many wait.
private struct VoiceClipWords: View {
    let clip: OwnerVoiceCandidate
    let isPlaying: Bool
    let left: Int
    @Environment(PlaybackStore.self) private var playback

    var body: some View {
        let source = clip.source
        let text = source?.text ?? ""
        let heard = isPlaying ? source?.heardText(at: playback.heardPosition) ?? "" : text
        let said = Text("“\(heard)").foregroundStyle(Palette.fg)
        let ahead = Text("\(String(text.dropFirst(heard.count)))”")
            .foregroundStyle(isPlaying ? Palette.muted : Palette.fg)
        VStack(spacing: Metrics.Spacing.xs) {
            Text("\(said)\(ahead)")
                .font(.settingsFigure)
                .accessibilityLabel("“\(text)”")
            Text(left == 1 ? "1 clip to check" : "\(left) clips to check")
                .font(.line).foregroundStyle(Palette.muted)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Two answers side by side, one under the other once the text is large.
private struct VoiceAnswers<Answers: View>: View {
    @ViewBuilder let answers: Answers
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let line =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: Metrics.Spacing.s)) : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
        line { answers }
    }
}

/// The page's one action, then what uses his voice.
private struct VoiceChoices: View {
    let status: OwnerVoiceStatus?
    let isReading: Bool
    let isAway: Bool
    let canPractice: Bool
    let recorder: VoiceSampleRecorder
    let actions: VoiceActions
    @Environment(CaptureStore.self) private var pendant
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            action.padding(.bottom, Metrics.Spacing.m)
            AreaSettingLine(key: SettingsMap.heyLife)
            if let setting = settings.value?.setting(SettingsMap.transcriber) {
                SettingsRowButton(
                    title: setting.label, detail: SpeechPlace.now(setting), id: AID.settingsRow(setting.key)
                ) { door.openSettings(.speechToText) }
            }
            if canRecord, pendant.hasKnownPendant {
                SettingsRowButton(title: "Record with your pendant", detail: "In the voice it hears every day") {
                    door.openSettings(.ownerVoiceRecording)
                }
            }
            if status?.state == .ready, canPractice {
                SettingsRowButton(title: "Practice “Hey Life”", detail: "Three times, for future training") {
                    door.openSettings(.ownerVoice)
                }
            }
        }
    }

    private var canRecord: Bool { status?.isConfirmed != nil && status?.canRecord == true }

    @ViewBuilder private var action: some View {
        switch recorder.phase {
        case .idle:
            if canRecord {
                Button(
                    (status?.samples ?? 1) > 0 ? "Record another sample" : "Record your voice", action: actions.record
                )
                .buttonStyle(.pill(.quiet)).disabled(isAway)
            } else if !isReading, status?.isConfirmed == nil {
                Button("Check again", action: actions.readAgain).buttonStyle(.pill(.quiet))
            }
        case .opening: Button("Cancel", action: recorder.discard).buttonStyle(.pill(.quiet))
        case .listening(let start):
            TimelineView(.explicit([start.addingTimeInterval(VoiceSampleLength.enough)])) { context in
                let isEnough = VoiceSampleLength.isEnough(context.date.timeIntervalSince(start))
                Button(isEnough ? "Stop" : "Cancel", action: recorder.stopOrCancel).buttonStyle(.pill(.quiet))
            }
        case .closing: Button("Finishing") { /* its own spinner */  }.buttonStyle(.pill(.quiet, isBusy: true))
        case .review:
            Button("Delete recording", action: actions.forget).buttonStyle(.pill(.quiet))
        case .saving, .refused: EmptyView()
        }
    }
}

extension OwnerVoiceCandidate {
    fileprivate var source: ReadAlongSource? {
        guard let timed = readAlong else { return nil }
        return ReadAlongSource(
            audio: jobUUID.map { .clip($0, from: start, to: end) }, text: timed.text, words: timed.timedWords)
    }
}

extension ReadAlongSource {
    /// The words heard once the player is at `position` seconds in its audio.
    fileprivate func heardText(at position: Double) -> String {
        guard let words, let lit = litWord(at: Int64((position - start) * 1000)) else { return "" }
        let length = words.prefix(lit + 1).reduce(0) { $0 + Int($1.count > 2 ? $1[2] : 0) }
        return String(text.utf16.prefix(length)) ?? text
    }
}

#if DEBUG
    private let sampleJob = "00000000-0000-4000-8000-000000000042"

    private func sampleClip(_ index: Int, _ said: String) -> OwnerVoiceCandidate {
        OwnerVoiceCandidate(
            jobId: sampleJob, turnIndex: index, start: 0, end: 3, day: "2026-12-20",
            words: said.split(separator: " ").enumerated().map {
                .init(text: String($0.element), start: Double($0.offset) * 0.3, end: Double($0.offset) * 0.3 + 0.3)
            })
    }

    private let sampleClips = VoiceClips(
        waiting: [sampleClip(0, "Can you call me back later?"), sampleClip(1, "I’ll bring the bread")], hasLooked: true)

    /// A made-up voice, long enough for any preview.
    private let sampleSound = SoundTrace(
        words: (0..<600).map { [Int64($0) * 420, Int64($0) * 420 + 260 + Int64($0 % 5) * 30, 4] })

    /// The page over made-up answers: `samples` nil is a computer that didn't say.
    private struct VoiceSample: View {
        var state = OwnerVoiceState.ready
        var samples: Int? = 24
        var isAnswered = true
        var isReading = false
        var isAway = false
        var clips = VoiceClips(hasLooked: true)
        var phase = VoiceSampleRecorder.Phase.idle
        var note: String?

        var body: some View {
            VoiceRecognitionContent(
                status: isAnswered ? OwnerVoiceStatus(state: state, exemplars: samples) : nil, isReading: isReading,
                isAway: isAway, canPractice: true, clips: clips,
                recorder: VoiceSampleRecorder(phase: phase, note: note, trace: sampleSound),
                clipPlay: ClipPlay(), actions: VoiceActions())
        }
    }

    /// Adding and taking a ray, by hand.
    private struct VoiceRaySample: View {
        @State private var samples = 22

        var body: some View {
            VStack(spacing: Metrics.Spacing.xl) {
                VoiceRing(samples: samples, sound: nil) { _ in Text("\(samples)").font(.settingsFigure) }
                VoiceAnswers {
                    Button("1 more") { samples += 1 }.buttonStyle(.pill(.filled))
                    Button("50 more") { samples += 50 }.buttonStyle(.pill(.quiet))
                }
            }
            .padding(Metrics.gutter).background(Palette.bg)
        }
    }

    #Preview("Voice, clips to check") { VoiceSample(clips: sampleClips).areaPreview() }
    #Preview("Voice, clips to check, dark") {
        VoiceSample(clips: sampleClips).areaPreview().preferredColorScheme(.dark)
    }
    #Preview("Voice, that's me on its way") {
        VoiceSample(
            clips: VoiceClips(waiting: sampleClips.waiting, hasLooked: true, confirming: sampleClips.waiting[0].id)
        ).areaPreview()
    }
    #Preview("Voice, known") { VoiceSample().areaPreview() }
    #Preview("Voice, 3 samples") { VoiceSample(samples: 3).areaPreview() }
    #Preview("Voice, 55 samples") { VoiceSample(samples: 55, clips: sampleClips).areaPreview() }
    #Preview("Voice, 240 samples") { VoiceSample(samples: 240).areaPreview().preferredColorScheme(.dark) }
    #Preview("Voice, listening") {
        VoiceSample(phase: .listening(since: .now)).areaPreview()
    }
    #Preview("Voice, listening, none yet, dark") {
        VoiceSample(state: .needed, samples: 0, phase: .listening(since: .now)).areaPreview()
            .preferredColorScheme(.dark)
    }
    #Preview("Voice, your recording") { VoiceSample(phase: .review(Data([0]))).areaPreview() }
    #Preview("Voice, recording not confirmed") {
        VoiceSample(
            phase: .review(Data([0])), note: "Your computer didn’t confirm it. Your recording is still here."
        ).areaPreview()
    }
    #Preview("Voice, your recording, out of reach") {
        VoiceSample(isAway: true, phase: .review(Data([0]))).areaPreview()
    }
    #Preview("Voice, not known yet") { VoiceSample(state: .needed, samples: 0).areaPreview() }
    #Preview("Voice, not known yet, dark") {
        VoiceSample(state: .needed, samples: 0).areaPreview().preferredColorScheme(.dark)
    }
    #Preview("Voice, 1 sample") { VoiceSample(samples: 1).areaPreview() }
    #Preview("Voice, not confirmed") { VoiceSample(state: .busy, samples: 0).areaPreview() }
    #Preview("Voice, no answer") {
        VoiceSample(isAnswered: false).areaPreview(unknown: ["voice.heyLife", "voice.transcriber"])
    }
    #Preview("Voice, reading") { VoiceSample(isAnswered: false, isReading: true).areaPreview(isRead: false) }
    #Preview("Voice, microphone refused") { VoiceSample(phase: .refused).areaPreview() }
    #Preview("Voice, computer out of reach") { VoiceSample(isAway: true, clips: sampleClips).areaPreview() }
    #Preview("Voice, large text") {
        VoiceSample(clips: sampleClips).areaPreview().dynamicTypeSize(.accessibility2)
    }
    #Preview("Voice, Duo sideways", traits: .fixedLayout(width: 852, height: 786)) {
        VoiceSample(samples: 55, clips: sampleClips).areaPreview()
    }
    #Preview("Voice, not known yet, Duo sideways, dark", traits: .fixedLayout(width: 852, height: 786)) {
        VoiceSample(state: .needed, samples: 0).areaPreview().preferredColorScheme(.dark)
    }
    #Preview("Voice, one more ray") { VoiceRaySample() }
#endif
