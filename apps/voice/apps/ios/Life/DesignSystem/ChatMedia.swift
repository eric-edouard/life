import AVFoundation
import ImageIO
import LifeConnector
import LifeUI
import Lottie
import SwiftUI
import UIKit

// What a chat message carries besides words (§10.4): its files, stickers and GIFs. Bytes stay in memory; only a video
// that needs a URL goes to its page's temp file (`PageTempFiles`), deleted when the page closes. Under the setting that
// stops animated images (`accessibilityPlayAnimatedImages`), stickers and loops hold their first frame.

/// A file in a chat (§10.4): a photo or a video as its thumb, at most `Metrics.Chat.thumb` on its longest side, aspect
/// kept, a spinner on its tile until the bytes come, a short "Couldn't load" when they can't; a voice note as its play
/// disc, line and transcript, its words lit as they play; any other file as its glyph, name and size in the network's
/// bubble. One the Mac doesn't hold says so, with the app that has it.
struct FileBubble: View {
    let kind: FileKind
    let name: String
    var size: Int?
    let look: ChatLook
    var isMine = false
    /// A photo or video's thumb (`form=thumb`), nil until read.
    var thumb: Data?
    /// The thumb could not be read.
    var hasFailed = false
    /// False: the network never gave the Mac this file (`present: false`).
    var isPresent = true
    /// A voice note: its words, its sound (its page's temp file) and its length in seconds (0: read off the sound).
    var voice: (transcript: String?, audio: URL?, seconds: Double)?
    /// The app that holds the file, when the Mac doesn't.
    var open: ChatOpen?
    /// A photo or video its words caption: drawn bare, for the words' bubble to hold (`TextBubble.media`).
    var isCaptioned = false
    /// "21:04": on a bare photo or video as `MediaTime`, at a file's foot; nil where the words' bubble shows it.
    var time: String?

    @State private var image: UIImage?

    var body: some View {
        if isCaptioned {
            media.task(id: thumb) { image = thumb.flatMap(UIImage.init(data:)) }
        } else {
            Group {
                if !isPresent {
                    bubble { CouldntShow(text: "Not on your computer", open: open) }
                } else if kind == .photo || kind == .video {
                    media
                } else {
                    bubble { row }
                }
            }
            .messageSide(isMine: isMine)
            .task(id: thumb) { image = thumb.flatMap(UIImage.init(data:)) }
        }
    }

    private func bubble(@ViewBuilder _ content: () -> some View) -> some View {
        MessageBubble(tone: isMine ? .sent : .theirs, look: look) { content() }.font(.line)
    }

    private var media: some View {
        let shape = RoundedRectangle(cornerRadius: look.radius)
        return Group {
            if let image {
                Image(uiImage: image).resizable().scaledToFit()
                    .frame(maxWidth: Metrics.Chat.thumb, maxHeight: Metrics.Chat.thumb)
                    .overlay { if kind == .video { PlayDisc() } }
                    .overlay(alignment: .bottomTrailing) { if let time, !isCaptioned { MediaTime(time: time) } }
                    .clipShape(shape)
                    .transition(.opacity)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(kind == .video ? "Video" : "Photo")
                    .accessibilityAddTraits(.isImage)
            } else if hasFailed || !isPresent {
                let text =
                    !isPresent
                    ? "Not on your computer" : kind == .video ? "Couldn't load the video" : "Couldn't load the photo"
                if isCaptioned {
                    CouldntShow(text: text, open: open).padding(Metrics.Spacing.s)
                } else {
                    bubble { CouldntShow(text: text, open: open) }
                }
            } else {
                Spinner()
                    .frame(width: Metrics.Chat.thumb * 0.75, height: Metrics.Chat.thumb * 0.75)
                    .background(Palette.tint, in: shape)
                    .accessibilityLabel(kind == .video ? "Video, loading" : "Photo, loading")
            }
        }
        .motion(Motion.standard, value: image != nil)
    }

    private var row: some View {
        VStack(alignment: .trailing, spacing: Metrics.Spacing.xs) {
            if let voice {
                VoiceNote(
                    transcript: voice.transcript, audio: voice.audio, seconds: voice.seconds, look: look,
                    tone: isMine ? .sent : .theirs)
            } else {
                HStack(spacing: Metrics.Spacing.s) {
                    Glyph(kind.mark).frame(width: Metrics.disc, height: Metrics.disc)
                        .background(look.quoteTint, in: .rect(cornerRadius: Metrics.Radius.control))
                    VStack(alignment: .leading, spacing: 0) {
                        Text(name).font(.lineStrong).lineLimit(2)
                        if let size { Text(size.formatted(.byteCount(style: .file))).opacity(Metrics.Opacity.dim) }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let time {
                Text(time).font(.meta).monospacedDigit().opacity(Metrics.Opacity.dim * 1.4)
            }
        }
    }
}

/// A message's time on its picture (a bare photo, a video, a sticker), as WhatsApp lays it: white on a dark capsule in
/// the corner. It sits on the picture, not the page, so it is the same in both themes.
private struct MediaTime: View {
    let time: String

    var body: some View {
        Text(time).font(.meta).monospacedDigit().foregroundStyle(.white)
            .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.xs / 2)
            .background(.black.opacity(Metrics.Opacity.faded), in: .capsule)
            .padding(Metrics.Spacing.s)
    }
}

/// A video's play mark on its thumb: a white mark on clear glass, as Photos draws it. It sits on the picture, not the
/// page, so it is the same in both themes.
private struct PlayDisc: View {
    var body: some View {
        Glyph(.play, size: Metrics.Chat.playDisc / 2).foregroundStyle(.white)
            .frame(width: Metrics.Chat.playDisc, height: Metrics.Chat.playDisc)
            .glassEffect(.clear, in: .circle)
            .environment(\.colorScheme, .dark)
            .accessibilityHidden(true)
    }
}

/// A file Life can't show (its thumb unread, a video that won't play, one the Mac never got): the alert mark, never one
/// that looks as if it plays, what went wrong, and the app that holds it (`ChatOpenLink`) when there is one. Photos,
/// videos and loops say it the same way, in one compact bubble, its words on one line after the mark, never wrapped.
private struct CouldntShow: View {
    let text: String
    let open: ChatOpen?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(.alert, size: Metrics.Chat.badge)
                Text(text).font(.lineStrong).lineLimit(1)
            }
            .fixedSize()
            if let open { ChatOpenLink(open: open) }
        }
    }
}

/// A voice note in its bubble: a play disc, its progress as a bar beside its length ("0:12"; the time heard while it
/// plays), then its transcript, each word lit as the sound reaches it (spread evenly over the note: the Mac gives no word
/// times). Played by the app's one player (`PlaybackStore`), as a voice clip's `ReadAlong` is.
private struct VoiceNote: View {
    let transcript: String?
    let audio: URL?
    /// Its length from the wire; 0: read off the sound once it is on the phone.
    let seconds: Double
    let look: ChatLook
    let tone: BubbleTone
    @Environment(PlaybackStore.self) private var playback
    @State private var measured: Double = 0

    private var id: String { audio?.absoluteString ?? "" }
    private var isCurrent: Bool { audio != nil && playback.playingID == id }
    private var isPlaying: Bool { isCurrent && playback.isPlaying }
    private var length: Double { seconds > 0 ? seconds : measured }
    private var heard: Double { isCurrent ? min(playback.heardPosition, length) : 0 }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.s) {
                if let audio {
                    Button {
                        if isPlaying {
                            playback.pause()
                        } else if isCurrent {
                            playback.resume()
                        } else {
                            playback.play(audio, id: id)
                        }
                    } label: {
                        // The bubble's ink as the disc, so it stands off the bubble as plainly as its words do
                        // (`ChatColoursTests`), in either theme; the mark in the page's own colour or the sent fill.
                        Glyph(isPlaying ? .pause : .play, size: Metrics.Chat.badge)
                            .foregroundStyle(tone == .sent ? look.sent : AnyShapeStyle(Palette.on))
                            .frame(width: Self.disc, height: Self.disc)
                            .background(look.ink(tone), in: .circle)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(isPlaying ? "Pause" : "Play")
                } else {
                    Glyph(.wave, size: Metrics.Chat.badge)
                }
                progress
                // Its length while still, the time heard while it plays; nothing until the length is known.
                if length > 0 {
                    Text(Self.clock(isCurrent ? heard : length)).font(.meta).monospacedDigit().fixedSize()
                        .opacity(Metrics.Opacity.dim * 1.4)
                }
            }
            if let transcript { words(transcript).fixedSize(horizontal: false, vertical: true) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(length > 0 ? "Voice message, \(Self.clock(length))" : "Voice message")
        .task(id: audio) {
            guard seconds <= 0, let audio, let time = try? await AVURLAsset(url: audio).load(.duration) else { return }
            measured = time.seconds.isFinite ? time.seconds : 0
        }
        .onDisappear { if isCurrent { playback.stop() } }
    }

    /// How far it has played: the heard part in the bubble's ink, the rest at a wash of it.
    private var progress: some View {
        let ink = look.ink(tone)
        return Capsule().fill(ink.opacity(Metrics.Opacity.faded))
            .overlay(alignment: .leading) {
                GeometryReader { bar in
                    Capsule().fill(ink).frame(width: length > 0 ? bar.size.width * heard / length : 0)
                }
            }
            .frame(minWidth: Metrics.tapTarget * 2, maxWidth: .infinity)
            .frame(height: Metrics.Spacing.xs - 1)
            .accessibilityHidden(true)
    }

    /// The play disc: lighter than a file's, next to the thin bar (UI review, 9 Dec).
    private static let disc: CGFloat = 36

    /// "0:12", "1:05".
    static func clock(_ seconds: Double) -> String {
        let whole = Int(seconds.rounded())
        return "\(whole / 60):\(String(format: "%02d", whole % 60))"
    }

    /// The transcript: whole while still, then the words heard in full ink and the rest in the second.
    private func words(_ transcript: String) -> Text {
        guard isCurrent, length > 0 else { return Text(transcript) }
        let words = transcript.split(separator: " ")
        let heard = Int((min(playback.heardPosition / length, 1) * Double(words.count)).rounded(.up))
        let said = Text(words.prefix(heard).joined(separator: " "))
        let toCome = Text(words.dropFirst(heard).joined(separator: " ")).foregroundStyle(.secondary)
        return Text("\(said) \(toCome)")
    }
}

extension FileKind {
    /// Its mark in a chat's file bubble.
    fileprivate var mark: Glyph.Mark {
        switch self {
        case .photo: .photo
        case .video: .play
        case .audio: .wave
        case .pdf, .document, .unknown: .doc
        }
    }
}

/// A sticker (D10, §10.4): no bubble, `Metrics.Chat.sticker` square, drawn by its format. An image from its full bytes
/// (animated by ImageIO), a video sticker as a muted loop, a Lottie one by lottie-ios, each read once; its alt emoji when
/// the format is unknown or its form fails to load or parse.
struct StickerView: View {
    /// The form the phone asks for, set by the Mac from the file's type.
    let format: Sticker.Format
    /// Its emoji, shown when it can't be drawn.
    let alt: String
    /// The file's token: its page's temp file for a video sticker.
    let token: String
    /// "21:04" in its corner, as `MediaTime`, just outside the sticker's box; nil shows none.
    var time: String? = nil
    /// Reads one form of the file (`full`, `playable`, `lottie`).
    let read: (ChatFileForm) async throws -> Data

    @Environment(\.pageID) private var pageID
    @Environment(\.accessibilityPlayAnimatedImages) private var playsAnimated
    @State private var shown: Shown?

    private enum Shown {
        case image(Data), video(URL), lottie(LottieAnimation), alt
    }

    var body: some View {
        ZStack {
            switch shown {
            case .image(let data): AnimatedImage(data: data, plays: playsAnimated).transition(.opacity)
            case .video(let url): LoopingVideo(url: url).transition(.opacity)
            case .lottie(let animation):
                LottieView(animation: animation)
                    .playbackMode(playsAnimated ? .playing(.toProgress(1, loopMode: .loop)) : .paused(at: .progress(0)))
                    .transition(.opacity)
            case .alt: altView.transition(.opacity)
            case nil: Color.clear
            }
        }
        .frame(width: Metrics.Chat.sticker, height: Metrics.Chat.sticker)
        // An image sticker that fills its box (a photo) keeps the photos' round corners; a cut-out one is untouched.
        .clipShape(.rect(cornerRadius: Metrics.Radius.control))
        .motion(Motion.standard, value: shown == nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Sticker \(alt)")
        .overlay(alignment: .bottomTrailing) { if let time { MediaTime(time: time).padding(-Metrics.Spacing.s) } }
        .task(id: token) { shown = await load() }
    }

    private var altView: some View {
        // As large as a drawn sticker: every sticker fills the same box.
        Text(alt).font(.system(size: Metrics.Chat.sticker * 0.8)).minimumScaleFactor(0.5)
    }

    private func load() async -> Shown {
        do {
            switch format {
            case .image: return .image(try await read(.full))
            case .lottie: return .lottie(try LottieAnimation.from(data: try await read(.lottie)))
            case .video:
                guard let pageID else { return .alt }
                let url = try await PageTempFiles.shared.file(token, named: "sticker.mp4", page: pageID) {
                    try await read(.playable)
                }
                // One that can't play is its emoji, never `LoopingVideo`'s failure bubble cut by the sticker's box.
                guard (try? await AVURLAsset(url: url).load(.isPlayable)) == true else { return .alt }
                return .video(url)
            case .unknown: return .alt
            }
        } catch {
            return .alt
        }
    }
}

/// An image from its bytes, its frames played by ImageIO when it has several (GIF, APNG, WebP) and `plays`; its first
/// frame otherwise.
private struct AnimatedImage: View {
    let data: Data
    let plays: Bool
    @State private var frame: CGImage?

    var body: some View {
        Group {
            if let frame {
                Image(decorative: frame, scale: 1).resizable().scaledToFit()
            } else if let image = UIImage(data: data) {
                Image(uiImage: image).resizable().scaledToFit()
            }
        }
        .task(id: plays) {
            guard plays else { return frame = nil }
            let run = FrameRun()
            CGAnimateImageDataWithBlock(data as CFData, nil) { _, image, stop in
                if run.isStopped { return stop.pointee = true }
                frame = image
            }
            while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
            run.isStopped = true
        }
    }
}

/// Stops an ImageIO animation from outside its block.
private final class FrameRun {
    var isStopped = false
}

/// A short video played muted, round and round (`AVPlayerLooper`): a GIF or a video sticker, from its page's temp file.
/// Its first frame, still, when animated images are off; when the file can't play, says so in a bubble fitted to its
/// words, with the app that holds it.
struct LoopingVideo: View {
    let url: URL
    var open: ChatOpen?
    /// Its width over its height, kept while it plays; nil: as wide as it is given.
    var aspect: CGFloat?
    /// Its longest side and corner while it plays (a GIF's); nil: its container's (a sticker's box). Its failure bubble
    /// is never held to it, so its words never spill past the page's edge.
    var side: CGFloat?
    var radius: CGFloat = 0
    @Environment(\.accessibilityPlayAnimatedImages) private var playsAnimated
    @State private var isPlayable: Bool?

    var body: some View {
        Group {
            switch isPlayable {
            case true?:
                LoopingPlayer(url: url, isPlaying: playsAnimated).aspectRatio(aspect, contentMode: .fit)
                    .frame(maxWidth: side, maxHeight: side)
                    .clipShape(.rect(cornerRadius: radius))
            case false?:
                // Fitted to its words, never to the video's shape.
                MessageBubble(tone: .theirs, look: .of(nil)) {
                    CouldntShow(text: "Couldn’t play the video", open: open)
                }
                .font(.line)
            case nil: Color.clear
            }
        }
        .accessibilityHidden(isPlayable != false)
        .task(id: url) { isPlayable = (try? await AVURLAsset(url: url).load(.isPlayable)) ?? false }
    }
}

private struct LoopingPlayer: UIViewRepresentable {
    let url: URL
    let isPlaying: Bool

    func makeUIView(context: Context) -> PlayerView {
        let view = PlayerView()
        view.looper = AVPlayerLooper(player: view.player, templateItem: AVPlayerItem(url: url))
        return view
    }

    func updateUIView(_ view: PlayerView, context: Context) {
        if isPlaying { view.player.play() } else { view.player.pause() }
    }

    static func dismantleUIView(_ view: PlayerView, coordinator: ()) {
        view.player.pause()
        view.looper?.disableLooping()
    }

    final class PlayerView: UIView {
        let player = AVQueuePlayer()
        var looper: AVPlayerLooper?

        override static var layerClass: AnyClass { AVPlayerLayer.self }

        override init(frame: CGRect) {
            super.init(frame: frame)
            player.isMuted = true
            player.preventsDisplaySleepDuringVideoPlayback = false
            (layer as? AVPlayerLayer)?.player = player
            (layer as? AVPlayerLayer)?.videoGravity = .resizeAspect
        }

        required init?(coder: NSCoder) { nil }
    }
}
