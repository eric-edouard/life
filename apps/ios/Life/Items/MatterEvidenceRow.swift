import Glance
import LifeUI
import LifeWire
import SwiftUI

/// Deterministic verbatim proof row for a Matter source: shows the exact stored quote, channel glyph, timestamp,
/// opens the source ref on tap, and provides a native 44 pt Play/Pause disc when the source carries pendant audio.
struct MatterEvidenceRow: View {
    let source: Matter.EvidenceSource
    /// The day drawn beside the row, said first on its button.
    var spokenDay: String?
    let formatTime: (Date) -> String

    @Environment(\.openURL) private var openURL
    @Environment(PlaybackStore.self) private var playback
    @State private var fetchingID: String?
    @State private var failedID: String?
    @State private var ownedPlaybackID: String?
    @State private var playTask: Task<Void, Never>?
    @State private var playToken = 0

    private var sourceMeta: String {
        let channel = source.channel.map { NetworkName.name($0) }
        return [channel, formatTime(source.at)].compactMap(\.self).joined(separator: " · ")
    }

    private var spoken: String {
        let quote = source.quote?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return [spokenDay, quote.isEmpty ? nil : quote, sourceMeta].compactMap(\.self).joined(separator: ". ")
    }

    private var channelGlyph: Glyph.Mark? {
        switch source.channel?.lowercased() {
        case "gmail", "mail", "email": .mail
        case "voice", "pendant", "heard": .wave
        case .some: .bubble
        case nil: source.audio != nil ? .wave : nil
        }
    }

    private var readAlongSource: ReadAlongSource? {
        guard let audio = source.audio, let jobUUID = UUID(uuidString: audio.jobId) else { return nil }
        return ReadAlongSource(
            audio: .clip(jobUUID, from: audio.start, to: audio.end),
            text: source.quote ?? "",
            words: nil
        )
    }

    var body: some View {
        HStack(alignment: .center, spacing: Metrics.Spacing.m) {
            if let readAlong = readAlongSource {
                inlinePlayButton(readAlong)
            }
            Button {
                if let url = URL.lifeOpen(source.ref) {
                    openURL(url)
                }
            } label: {
                HStack(alignment: .top, spacing: Metrics.Spacing.m) {
                    if readAlongSource == nil {
                        Capsule()
                            .fill(Palette.muted)
                            .frame(width: Metrics.Spacing.xs / 2)
                            .accessibilityHidden(true)
                    }
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        if let quote = source.quote?.trimmingCharacters(in: .whitespacesAndNewlines), !quote.isEmpty {
                            Text("“\(quote)”")
                                .font(.body15)
                                .foregroundStyle(Palette.fg)
                                .multilineTextAlignment(.leading)
                                .fixedSize(horizontal: false, vertical: true)
                        } else {
                            Text(source.channel?.capitalized ?? "Source")
                                .font(.body15)
                                .foregroundStyle(Palette.fg)
                        }
                        HStack(spacing: Metrics.Spacing.compact) {
                            if let mark = channelGlyph {
                                Glyph(mark, size: 12)
                            }
                            if !sourceMeta.isEmpty {
                                Text(sourceMeta)
                            }
                            Glyph(.open, size: 11)
                        }
                        .font(.meta)
                        .foregroundStyle(Palette.muted)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(minHeight: Metrics.tapTarget, alignment: .leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(spoken)
            .accessibilityHint("Opens the original source")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onDisappear {
            playTask?.cancel()
            playTask = nil
            if let owned = ownedPlaybackID, playback.playingID == owned {
                playback.stop()
            }
            ownedPlaybackID = nil
        }
    }

    /// Native 44 pt Play/Pause disc for pendant voice clips (plays strictly on tap, never automatically).
    private func inlinePlayButton(_ clip: ReadAlongSource) -> some View {
        let id = clip.playbackID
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
                playInline(clip)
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
        .accessibilityLabel(isPlaying ? GlanceCopy.pause : GlanceCopy.play)
    }

    private func playInline(_ clip: ReadAlongSource) {
        let id = clip.playbackID
        playTask?.cancel()
        playToken += 1
        let token = playToken
        fetchingID = id
        failedID = nil
        playTask = Task {
            let played = await playback.play(clip, at: 0, id: id)
            guard !Task.isCancelled, playToken == token else {
                if played, playback.playingID == id { playback.stop() }
                return
            }
            if fetchingID == id { fetchingID = nil }
            if played {
                ownedPlaybackID = id
            } else {
                failedID = id
            }
        }
    }
}
