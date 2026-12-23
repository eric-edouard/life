import CaptureTypes
import LifeNavigation
import LifeReadState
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
        if status.state == .ready || status.state == .needed {
            voiceChecks.resolve(ticket, hasProfile: status.state == .ready, isThin: status.isThin)
        }
        return status
    }
}

/// Does Life know his voice: where it stands, clips to say yes or no to, and what uses it.
struct VoiceRecognitionPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(SyncStore.self) private var sync
    @Environment(PlaybackStore.self) private var playback
    @State private var status: OwnerVoiceStatus?
    @State private var clips: [OwnerVoiceCandidate]?
    /// The clip whose Yes is on its way.
    @State private var confirming: String?

    var body: some View {
        VoiceRecognitionContent(status: status, clips: clips, confirming: confirming, answer: answer)
            .task {
                async let settings: Void = life.refreshSettings()
                async let voice = sync.readVoice()
                status = await voice
                let found = await readClips()
                if !Task.isCancelled { Motion.animate { clips = found } }
                _ = await settings
            }
            .onDisappear {
                if let playing = playback.playingID,
                    clips?.contains(where: { $0.source?.playbackID == playing }) == true
                {
                    playback.stop()
                }
            }
    }

    private func readClips() async -> [OwnerVoiceCandidate] {
        guard let client = sync.client else { return [] }
        return await loadOwnerVoiceCandidates(missedWakes: LiveMissedWakeTurns(api: life.api)) { turns in
            try await client.ownerVoiceCandidates(turns: turns)
        }
        .filter(\.isPlayableWithWords)
    }

    /// Yes teaches Life his voice; No only puts the clip away. A clip Life can't use goes without a word.
    private func answer(_ clip: OwnerVoiceCandidate, isHim: Bool) {
        guard confirming == nil else { return }
        if let id = clip.source?.playbackID, playback.playingID == id { playback.stop() }
        guard isHim, let client = sync.client else {
            Motion.animate { clips?.removeAll { $0.id == clip.id } }
            return
        }
        confirming = clip.id
        Task {
            do {
                _ = try await client.confirmOwnerVoice(
                    jobId: clip.jobId, turnIndex: clip.turnIndex, start: clip.start, end: clip.end)
            } catch { /* said by the clip going, and by where his voice still stands */  }
            Motion.animate { clips?.removeAll { $0.id == clip.id } }
            confirming = nil
            if let now = await sync.readVoice() { status = now }
        }
    }
}

private struct VoiceRecognitionContent: View {
    /// Nil: his computer hasn't said.
    let status: OwnerVoiceStatus?
    /// Nil while they are read.
    let clips: [OwnerVoiceCandidate]?
    let confirming: String?
    let answer: (OwnerVoiceCandidate, Bool) -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        SettingsPageScaffold(
            title: "Voice recognition", question: "Does Life know your voice?", ask: .pendant
        ) {
            VoiceLine(stacksAt: \.isAccessibilitySize) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
                    if let detail { Text(detail).font(.line).foregroundStyle(Palette.muted) }
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            } keys: {
                if let status, status.canRecord, let isConfirmed = status.isConfirmed {
                    GlassKey(
                        title: isConfirmed ? "Record more" : "Record a sample", isDisabled: life.isOutOfReach
                    ) { door.openSettings(.ownerVoiceRecording) }
                }
            }
            .frame(minHeight: Metrics.Settings.row)
            SettingsGroupTitle(title: "Is this you?")
            if let clips {
                if clips.isEmpty {
                    Text("No clips to check.").font(.line).foregroundStyle(Palette.muted)
                        .padding(.vertical, Metrics.Spacing.m)
                }
                ForEach(clips) { clip in
                    VoiceClipRow(clip: clip, isBusy: confirming == clip.id) { answer(clip, $0) }
                        .disabled(confirming != nil || life.isOutOfReach)
                }
            } else {
                Spinner().frame(minHeight: Metrics.Settings.row)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                AreaSettingLine(key: SettingsMap.heyLife)
                if let setting = settings.value?.setting(SettingsMap.transcriber) {
                    SettingsRowButton(
                        title: setting.label, detail: SpeechPlace.now(setting), id: AID.settingsRow(setting.key)
                    ) { door.openSettings(.speechToText) }
                }
            }
            .padding(.top, Metrics.Spacing.l)
        }
    }

    private var title: String {
        switch status?.isConfirmed {
        case true: "Your voice is confirmed"
        case false: "Your voice isn’t confirmed"
        default: "Unknown"
        }
    }

    private var detail: String? {
        guard let status else { return nil }
        if status.state == .unavailable { return status.unavailableLine }
        return status.isConfirmed == nil
            ? nil : status.exemplars.map { $0 == 1 ? "1 training clip" : "\($0) training clips" }
    }
}

extension OwnerVoiceStatus {
    /// Whether Life knows his voice well; nil when his computer can't say.
    fileprivate var isConfirmed: Bool? {
        switch state {
        case .ready: !isThin
        case .needed, .retry: false
        case .unavailable, .busy, .unknown: nil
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

/// Words with their keys at the end of the line, or under it once the text is large.
private struct VoiceLine<Words: View, Keys: View>: View {
    let stacksAt: (DynamicTypeSize) -> Bool
    @ViewBuilder let words: Words
    @ViewBuilder let keys: Keys
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let line =
            stacksAt(size)
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.s))
        line {
            words
            HStack(spacing: Metrics.Spacing.s) { keys }
        }
        .padding(.vertical, Metrics.Spacing.xs)
    }
}

/// One clip: hear it, then say whether it is him.
private struct VoiceClipRow: View {
    let clip: OwnerVoiceCandidate
    let isBusy: Bool
    let answer: (Bool) -> Void
    @Environment(PlaybackStore.self) private var playback
    @State private var isLoading = false

    var body: some View {
        let source = clip.source
        let isPlaying = source.map { playback.playingID == $0.playbackID } ?? false
        let said = source?.text ?? ""
        VoiceLine(stacksAt: { $0 >= .xxLarge }) {
            HStack(spacing: Metrics.Spacing.s) {
                Button {
                    listen(source, isPlaying: isPlaying)
                } label: {
                    Group {
                        if isLoading { Spinner(size: .small) } else { Glyph(isPlaying ? .pause : .play, size: 16) }
                    }
                    .foregroundStyle(Palette.fg)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).contentShape(.circle)
                }
                .buttonStyle(.plain)
                .glassEffect(.control.interactive(), in: .circle)
                .accessibilityLabel(isPlaying ? "Pause" : "Play")
                .accessibilityValue(said)
                Text("“\(said)”").font(.rowTitle).foregroundStyle(Palette.fg).lineLimit(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        } keys: {
            if isBusy {
                Spinner(size: .small).frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
            } else {
                GlassKey(title: "Yes") { answer(true) }.accessibilityHint("Teaches Life this is your voice")
                GlassKey(title: "No") { answer(false) }.accessibilityHint("Puts this clip away")
            }
        }
        .accessibilityElement(children: .contain)
    }

    private func listen(_ source: ReadAlongSource?, isPlaying: Bool) {
        guard !isPlaying else {
            playback.stop()
            return
        }
        guard let source, !isLoading else { return }
        isLoading = true
        Task {
            _ = await playback.play(source, at: 0, id: source.playbackID)
            isLoading = false
        }
    }
}

#if DEBUG
    private func sampleClip(_ index: Int, _ said: String) -> OwnerVoiceCandidate {
        OwnerVoiceCandidate(
            jobId: "00000000-0000-4000-8000-000000000042", turnIndex: index, start: 0, end: 3, day: "2026-12-20",
            words: said.split(separator: " ").enumerated().map {
                .init(text: String($0.element), start: Double($0.offset) * 0.3, end: Double($0.offset) * 0.3 + 0.3)
            })
    }

    #Preview("Voice recognition") {
        VoiceRecognitionContent(
            status: OwnerVoiceStatus(state: .ready, exemplars: 24),
            clips: [sampleClip(0, "Can you call me back later?"), sampleClip(1, "I’ll bring the bread")],
            confirming: nil, answer: { _, _ in /* made up */ }
        ).areaPreview()
    }
    #Preview("Voice recognition, long, dark") {
        VoiceRecognitionContent(
            status: OwnerVoiceStatus(state: .ready, exemplars: 1),
            clips: (0..<8).map {
                sampleClip($0, "Remind me to call the garage tomorrow morning about the winter tyres and the brakes")
            }, confirming: "00000000-0000-4000-8000-000000000042#1", answer: { _, _ in /* made up */ }
        ).areaPreview().preferredColorScheme(.dark)
    }
    #Preview("Voice recognition, no clips") {
        VoiceRecognitionContent(
            status: OwnerVoiceStatus(state: .needed), clips: [], confirming: nil, answer: { _, _ in /* made up */ }
        ).areaPreview()
    }
    #Preview("Voice recognition, unknown") {
        VoiceRecognitionContent(status: nil, clips: nil, confirming: nil, answer: { _, _ in /* made up */ })
            .areaPreview(unknown: ["voice.heyLife", "voice.transcriber"])
    }
#endif
