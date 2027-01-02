import LifeSettingsMeta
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
    /// `older` hears that it is from before voice setup.
    @discardableResult func readVoice(older: () -> Void = { /* only its own page says so */  }) async
        -> OwnerVoiceStatus?
    {
        guard let client, let server = pairedServerID else { return nil }
        let ticket = voiceChecks.begin()
        let status: OwnerVoiceStatus
        do { status = try await client.readOwnerVoice() } catch {
            if (error as? ServerClient.ClientError)?.lacksVoiceSetup == true { older() }
            return nil
        }
        guard !Task.isCancelled, pairedServerID == server else { return nil }
        keepVoice(status, ticket)
        return status
    }

    /// What his computer just said of his voice, for every screen that shows it.
    func keepVoice(_ status: OwnerVoiceStatus, _ ticket: Int) {
        guard status.state == .ready || status.state == .needed else { return }
        voiceChecks.resolve(ticket, hasProfile: status.state == .ready)
    }
}

/// Does Life know his voice: his samples drawn as rays, one clip at a time to say yes or no to, a sample to record,
/// and what uses his voice.
struct VoiceRecognitionPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(SyncStore.self) private var sync
    @Environment(PlaybackStore.self) private var playback
    @Environment(Toasts.self) private var toasts
    @Environment(OutsideThreadDoor.self) private var door
    @State private var standing = VoiceStanding()
    @State private var clips = VoiceClips()
    @State private var clipPlay = ClipPlay()
    @State private var isReading = true
    /// His computer, as last read, is from before voice setup.
    @State private var isComputerOlder = false
    @State private var canPractice = false

    var body: some View {
        VoiceRecognitionContent(
            status: standing.status, isReading: isReading, isAway: life.isOutOfReach, canPractice: canPractice,
            isComputerOlder: isComputerOlder, clips: clips, clipPlay: clipPlay,
            actions: VoiceActions(answer: answer, record: record, readAgain: readAgain)
        )
        // Read again once his computer is back.
        .task(id: life.isOutOfReach) {
            async let settings: Void = life.refreshSettings()
            await read()
            _ = await settings
        }
        // Another clip in front, or none: the last one is never heard over it.
        .onChange(of: clips.waiting.first?.id) { hush() }
        .onChange(of: life.isOutOfReach) { _, isAway in if isAway { hush() } }
        .onDisappear { hush() }
    }

    private func readAgain() {
        Task { await read() }
    }

    /// What this page plays ends, one still on its way too.
    private func hush() {
        if let id = clipPlay.cancel(), playback.playingID == id { playback.stop() }
    }

    private func record() {
        hush()
        clips.note = nil
        let saved: (OwnerVoiceStatus) -> Void = { status in
            let ticket = standing.ask()
            standing.take(status, asked: ticket)
        }
        door.open(.pendant(.detail(.recordVoice(known: standing.status, saved: saved))), zoom: .system)
    }

    private func read() async {
        isReading = standing.status == nil
        let ticket = standing.ask()
        var isOlder = false
        let now = await sync.readVoice { isOlder = true }
        guard !Task.isCancelled else { return }
        isComputerOlder = isOlder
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
    var record: () -> Void = { /* made up */  }
    var readAgain: () -> Void = { /* made up */  }
}

private struct VoiceRecognitionContent: View {
    /// Nil: his computer hasn't said.
    let status: OwnerVoiceStatus?
    let isReading: Bool
    let isAway: Bool
    let canPractice: Bool
    var isComputerOlder = false
    let clips: VoiceClips
    let clipPlay: ClipPlay
    let actions: VoiceActions

    var body: some View {
        PicturePage(
            title: "Voice recognition", subtitle: VoiceRecognitionWords.subtitle(status, isReading: isReading)
        ) {
            VoicePicture(
                status: status, isReading: isReading, isAway: isAway, needsUpdate: needsUpdate, clips: clips,
                clipPlay: clipPlay,
                actions: actions)
        } choices: {
            VoiceChoices(
                status: status, isReading: isReading, isAway: isAway, needsUpdate: needsUpdate,
                canPractice: canPractice, actions: actions)
        }
    }

    /// Which side is proven too old for it, in words.
    private var needsUpdate: String? {
        isComputerOlder ? OwnerVoiceStatus.olderComputerLine : status?.state == .unknown ? status?.unknownLine : nil
    }
}

/// The rays around their round key, the words under them, and the answer they ask for.
private struct VoicePicture: View {
    let status: OwnerVoiceStatus?
    let isReading: Bool
    /// His computer is out of reach.
    let isAway: Bool
    let needsUpdate: String?
    let clips: VoiceClips
    let clipPlay: ClipPlay
    let actions: VoiceActions
    @Environment(PlaybackStore.self) private var playback

    /// What the picture is about now.
    private enum Moment {
        case away, clip(OwnerVoiceCandidate), standing
    }

    private var moment: Moment {
        if isAway { .away } else if let clip = clips.waiting.first { .clip(clip) } else { .standing }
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

    private func isPlaying(_ clip: OwnerVoiceCandidate) -> Bool {
        clip.source.map { playback.playingID == $0.playbackID } ?? false
    }

    private func sound(in moment: Moment) -> VoiceRingSound? {
        guard case .clip(let clip) = moment, isPlaying(clip), let source = clip.source else { return nil }
        let trace = SoundTrace(words: source.words ?? [])
        return .init(trace: { trace }, seconds: { _ in playback.heardPosition - source.start })
    }

    // MARK: The round key

    @ViewBuilder private func key(in moment: Moment) -> some View {
        switch moment {
        case .clip(let clip):
            let isOn = isPlaying(clip)
            RoundVoiceKey(
                label: isOn ? "Stop" : "Play this clip", mark: clipPlay.isLoading ? nil : isOn ? .pause : .play,
                isDisabled: clips.confirming != nil
            ) { isOn ? playback.stop() : hear(clip) }
        case .away, .standing:
            RoundVoiceKey(label: "Record your voice", mark: .mic, isDisabled: !canRecord, action: actions.record)
        }
    }

    private var canRecord: Bool { !isAway && needsUpdate == nil && status?.canRecord != false }

    private func hear(_ clip: OwnerVoiceCandidate) {
        guard let source = clip.source, !clipPlay.isLoading else { return }
        clipPlay.start(source.playbackID, play: { await playback.play(source, at: 0, id: source.playbackID) })
    }

    // MARK: The words

    @ViewBuilder private func words(in moment: Moment) -> some View {
        switch moment {
        case .away:
            VoiceWords(title: "Can’t reach your computer") { Text("Life keeps what it knows of your voice there.") }
        case .clip(let clip):
            VoiceClipWords(clip: clip, isPlaying: isPlaying(clip), left: clips.waiting.count)
            if let note = clips.note { VoiceNoteLine(text: note) }
        case .standing:
            if isReading {
                Spinner().frame(minHeight: Metrics.Settings.row)
            } else {
                let standing = VoiceRecognitionWords.standing(status, hasLooked: clips.hasLooked)
                VoiceWords(title: standing.title) {
                    if let detail = needsUpdate ?? standing.detail { Text(detail) }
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
        case .away, .standing: EmptyView()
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
    let needsUpdate: String?
    let canPractice: Bool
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
                    title: setting.label, detail: SpeechPlace.now(setting), id: AID.settingsRow(setting.key),
                    zooming: { door.openSettings(.speechToText, zoom: .from($0)) }
                )
            }
            if canRecord, pendant.hasKnownPendant {
                SettingsRowButton(
                    title: "Record with your pendant", detail: "In the voice it hears every day",
                    zooming: { door.openSettings(.ownerVoiceRecording, zoom: .from($0)) }
                )
            }
            if status?.state == .ready, canPractice {
                SettingsRowButton(
                    title: "Practice “Hey Life”", detail: "Three times, for future training",
                    zooming: { door.openSettings(.ownerVoicePractice, zoom: .from($0)) }
                )
            }
            WhoRows()
        }
    }

    private var canRecord: Bool { needsUpdate == nil && status?.canRecord != false }

    @ViewBuilder private var action: some View {
        if needsUpdate != nil {
            Button(PhoneCopy.openUpdates) { door.openUpdates() }.buttonStyle(.pill(.filled))
        }
        if canRecord {
            let isFirst = (status?.samples ?? 0) == 0
            Button(isFirst ? "Record your voice" : "Record another sample", action: actions.record)
                .buttonStyle(.pill(isFirst ? .filled : .quiet)).disabled(isAway)
        }
        if !isReading, status?.isConfirmed == nil {
            Button("Check again", action: actions.readAgain).buttonStyle(.pill(.quiet))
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

    /// The page over made-up answers: `samples` nil is a computer that didn't say.
    private struct VoiceSample: View {
        var state = OwnerVoiceState.ready
        var samples: Int? = 24
        var isAnswered = true
        var isReading = false
        var isAway = false
        var clips = VoiceClips(hasLooked: true)

        var body: some View {
            VoiceRecognitionContent(
                status: isAnswered ? OwnerVoiceStatus(state: state, exemplars: samples) : nil, isReading: isReading,
                isAway: isAway, canPractice: true, clips: clips,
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
    #Preview("Voice, that’s me on its way") {
        VoiceSample(
            clips: VoiceClips(waiting: sampleClips.waiting, hasLooked: true, confirming: sampleClips.waiting[0].id)
        ).areaPreview()
    }
    #Preview("Voice, known") { VoiceSample().areaPreview() }
    #Preview("Voice, 3 samples") { VoiceSample(samples: 3).areaPreview() }
    #Preview("Voice, 55 samples") { VoiceSample(samples: 55, clips: sampleClips).areaPreview() }
    #Preview("Voice, 240 samples") { VoiceSample(samples: 240).areaPreview().preferredColorScheme(.dark) }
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
    #Preview("Voice, computer out of reach") { VoiceSample(isAway: true, clips: sampleClips).areaPreview() }
    #Preview("Voice, large text") {
        VoiceSample(clips: sampleClips).areaPreview().dynamicTypeSize(.accessibility2)
    }
    #Preview("Voice, one more ray") { VoiceRaySample() }
#endif
