import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// The voices page's way in (Rule 10, `5-voices/design/index.html`): every voice waiting, each row with a 44 pt inline
/// Play button, Life's concise guess or conversation title, and one detail line. Nothing ticked, nothing confirmed in
/// bulk: a row opens that voice, and "One by one" walks them all. Under them, what he named since the app started
/// (tapping a queued one opens it to inspect or Cancel).
struct VoicesList: View {
    /// The voices he answered that no longer wait, oldest first.
    let named: [ThreadRequests.NamedVoice]
    /// When a moment was heard ("Wed at 16:24").
    let heard: (RequestForOwner.Clip) -> String?
    let open: (String) -> Void
    let oneByOne: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(PlaybackStore.self) private var playback
    @Environment(\.dismiss) private var dismiss
    @AppStorage(SpeedPill.key) private var speed: Double = 1
    @State private var fetchingID: String?
    @State private var failedID: String?
    @State private var ownedPlaybackID: String?
    @State private var playToken = 0
    @State private var playTask: Task<Void, Never>?

    private var waiting: [RequestForOwner] { cards.voiceAsks.compactMap(\.requestForOwner) }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if waiting.isEmpty {
                NoticeBlock(
                    title: "All voices named",
                    message: named.isEmpty ? "Nothing left to name right now." : nil,
                    isSettled: true,
                    mark: .tick
                )
                Button(PhoneCopy.backToChat) { dismiss() }
                    .buttonStyle(.pill(.quiet))
            } else {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(waiting.count == 1 ? "1 voice to name" : "\(waiting.count) voices to name")
                        .font(.profileName)
                        .foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("Best with headphones.")
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                }

                if waiting.count > 1 {
                    Button("One by one", action: oneByOne)
                        .buttonStyle(.pill(.filled, size: .large))
                        .identified(AID.voicesOneByOne)
                }

                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    ForEach(waiting, id: \.ref) { voice in waitingRow(voice) }
                }
            }

            if !named.isEmpty {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    Text("Named just now")
                        .font(.heading)
                        .foregroundStyle(Palette.muted)
                    ForEach(named, id: \.ref) { voice in namedRow(voice) }
                }
                .padding(.top, Metrics.Spacing.s)
            }
        }
        .onDisappear {
            playTask?.cancel()
            playToken += 1
            if let owned = ownedPlaybackID, playback.playingID == owned {
                playback.stop()
            }
            ownedPlaybackID = nil
        }
    }

    private func waitingRow(_ voice: RequestForOwner) -> some View {
        let clip = voice.latestVoiceClip?.trimmed()
        let source = clip.map(ReadAlongSource.init)
        return HStack(spacing: Metrics.Spacing.m) {
            if let source, source.audio != nil {
                inlinePlayButton(source, voiceTitle: voice.voiceListRowTitle)
            } else {
                Glyph(.wave, size: 18)
                    .foregroundStyle(Palette.muted)
                    .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                    .background(Palette.tint, in: .circle)
                    .accessibilityHidden(true)
            }
            Button {
                open(voice.ref)
            } label: {
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(voice.voiceListRowTitle)
                        .font(.rowTitle)
                        .foregroundStyle(voice.isVoiceListRowGuess ? Palette.ai : Palette.fg)
                        .accessibleLineLimit()
                    if let sub = detail(voice) {
                        Text(sub)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                            .accessibleLineLimit()
                    }
                }
                .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget, alignment: .leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .identified(AID.voicesListRow(voice.ref))
        }
    }

    /// 44 pt inline Play/Pause disc (Rule 10): plays strictly on tap, never automatically.
    private func inlinePlayButton(_ source: ReadAlongSource, voiceTitle: String) -> some View {
        let id = source.playbackID
        let isCurrent = playback.playingID == id
        let isPlaying = isCurrent && playback.isPlaying
        let isFetching = fetchingID == id
        let hasFailed = failedID == id
        return Button {
            if isPlaying {
                playback.pause()
            } else if isCurrent {
                ownedPlaybackID = id
                playback.resume()
            } else {
                playInline(source)
            }
        } label: {
            Group {
                if isFetching {
                    Spinner(size: .small)
                } else if hasFailed {
                    Glyph(.alert, size: 18)
                } else {
                    Glyph(isPlaying ? .pause : .play, size: 18)
                }
            }
            .foregroundStyle(hasFailed ? Palette.flag : Palette.fg)
            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
            .background(Palette.glass, in: .circle)
            .contentShape(.circle)
        }
        .buttonStyle(.plain)
        .disabled(isFetching)
        .accessibilityLabel(
            isFetching
                ? PhoneCopy.loadingVoice(voiceTitle)
                : hasFailed
                    ? PhoneCopy.couldntLoadVoice(voiceTitle)
                    : isPlaying ? "\(GlanceCopy.pause) \(voiceTitle)" : "\(GlanceCopy.play) \(voiceTitle)"
        )
    }

    private func playInline(_ source: ReadAlongSource) {
        let id = source.playbackID
        playTask?.cancel()
        playToken += 1
        let token = playToken
        fetchingID = id
        failedID = nil
        playTask = Task {
            let played = await playback.play(source, at: 0, id: id)
            guard !Task.isCancelled, playToken == token else {
                if played, playback.playingID == id { playback.stop() }
                return
            }
            if fetchingID == id { fetchingID = nil }
            if played {
                ownedPlaybackID = id
                playback.setRate(Float(speed))
            } else {
                failedID = id
            }
        }
    }

    /// Conversation and time when the title is a guess, else the voice's quote and time.
    private func detail(_ voice: RequestForOwner) -> String? {
        let latest = voice.latestVoiceClip
        if voice.isVoiceListRowGuess {
            let line = [latest?.conversation, latest.flatMap(heard)].compactMap(\.self)
            return line.isEmpty ? nil : line.joined(separator: " · ")
        }
        if let text = latest?.trimmed().text, !text.isEmpty {
            return "“\(text)”"
        }
        return latest.flatMap(heard)
    }

    /// A voice he answered: neutral/initial circle, who he said it is, conversation/time, and either
    /// "Waiting for your computer…" (tappable to open and Cancel) or a sage checkmark.
    private func namedRow(_ voice: ThreadRequests.NamedVoice) -> some View {
        let isQueued = cards.isQueued(voice.ref)
        let row = HStack(spacing: Metrics.Spacing.m) {
            Circle()
                .fill(Palette.tint)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                .overlay {
                    if let initial = voice.who.first {
                        Text(String(initial).uppercased())
                            .font(.heading)
                            .foregroundStyle(Palette.fg)
                    }
                }
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(voice.who)
                    .font(.rowTitle)
                    .foregroundStyle(Palette.fg)
                    .accessibleLineLimit()
                let sub = [voice.heard?.conversation, voice.heard.flatMap(heard)].compactMap(\.self)
                    .joined(separator: " · ")
                if !sub.isEmpty {
                    Text(sub)
                        .font(.line)
                        .foregroundStyle(Palette.muted)
                        .accessibleLineLimit()
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if isQueued {
                Text(UICopy.queued)
                    .font(.threadCaption)
                    .foregroundStyle(Palette.muted)
                    .multilineTextAlignment(.trailing)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Glyph(.tick, size: 14)
                    .foregroundStyle(Palette.ok)
                    .padding(Metrics.Spacing.xs)
                    .background(Palette.ok.opacity(Metrics.Opacity.wash), in: .circle)
                    .accessibilityHidden(true)
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(AID.voicesNamed(voice.ref))

        return Group {
            if isQueued {
                Button {
                    open(voice.ref)
                } label: {
                    row.contentShape(.rect)
                }
                .buttonStyle(.plain)
            } else {
                row
            }
        }
    }
}
