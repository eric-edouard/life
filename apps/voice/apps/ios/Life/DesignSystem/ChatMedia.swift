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
/// kept, a spinner on its tile until the bytes come, the same tile saying so when they can't or the Mac never got them; any other file as its
/// glyph, name and size in the network's bubble (a voice note is `VoiceNoteBubble`). One the Mac doesn't hold says so, with the app that has it.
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
    /// What a failed thumb says, when not its kind's own words (a GIF's).
    var failedWords: String?
    /// False: the network never gave the Mac this file (`present: false`).
    var isPresent = true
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
                if kind == .photo || kind == .video {
                    media
                } else if !isPresent {
                    bubble { CouldntShow(text: "Not on your computer", open: open) }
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
                    ? "Not on your computer"
                    : failedWords ?? (kind == .video ? "Couldn’t load this video" : "Couldn’t load this photo")
                if isCaptioned {
                    CouldntShow(text: text, open: open).padding(Metrics.Spacing.s)
                } else {
                    MediaFailed(isVideo: kind == .video, text: text, open: open, time: time, radius: look.radius)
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
            HStack(spacing: Metrics.Spacing.s) {
                Glyph(kind.mark).frame(width: Metrics.disc, height: Metrics.disc)
                    .background(look.quoteTint, in: .rect(cornerRadius: Metrics.Radius.control))
                VStack(alignment: .leading, spacing: 0) {
                    Text(name).font(.lineStrong).lineLimit(2)
                    if let size { Text(size.formatted(.byteCount(style: .file))).opacity(Metrics.Opacity.dim) }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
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

/// A photo or video Life can't show, as its own tile (the loading tile's shape and fill, in both themes): its mark
/// struck through, a short line that wraps, its time, and the app that holds it (`ChatOpenLink`) when there is one.
private struct MediaFailed: View {
    let isVideo: Bool
    let text: String
    let open: ChatOpen?
    var time: String?
    let radius: CGFloat

    var body: some View {
        VStack(spacing: Metrics.Spacing.s) {
            Glyph(isVideo ? .playOff : .photo, size: Metrics.Chat.playDisc / 2)
            Text(text).font(.meta).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            if let open { ChatOpenLink(open: open) }
            if let time { Text(time).font(.meta).monospacedDigit().frame(maxWidth: .infinity, alignment: .trailing) }
        }
        .foregroundStyle(Palette.muted)
        .padding(Metrics.Spacing.m)
        .frame(width: Metrics.Chat.thumb * 0.75)
        .frame(minHeight: Metrics.Chat.thumb * 0.5)
        .background(Palette.tint, in: .rect(cornerRadius: max(radius, Metrics.Radius.control)))
        .accessibilityElement(children: .combine)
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

/// A document the Mac never got, or a captioned photo or video Life can't show (a bare one is `MediaFailed`): the alert
/// mark, what went wrong on one line after it, and the app that holds it (`ChatOpenLink`) when there is one.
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
/// the format is unknown or its form fails to load, parse or play.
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
        /// Its bytes, and its first frame decoded off the main actor.
        case image(Data, UIImage?), video(URL), lottie(LottieAnimation), alt
    }

    var body: some View {
        ZStack {
            switch shown {
            case .image(let data, let still):
                AnimatedImage(data: data, still: still, plays: playsAnimated).transition(.opacity)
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

    @concurrent private nonisolated static func decoded(_ data: Data) async -> UIImage? {
        UIImage(data: data)?.preparingForDisplay()
    }

    private var altView: some View {
        // As large as a drawn sticker: every sticker fills the same box.
        Text(alt).font(.system(size: Metrics.Chat.sticker * 0.8)).minimumScaleFactor(0.5)
    }

    private func load() async -> Shown {
        do {
            switch format {
            case .image:
                let data = try await read(.full)
                return .image(data, await Self.decoded(data))
            case .lottie: return .lottie(try LottieAnimation.from(data: try await read(.lottie)))
            case .video:
                guard let pageID else { return .alt }
                let url = try await PageTempFiles.shared.file(token, named: "sticker.mp4", page: pageID) {
                    try await read(.playable)
                }
                // One that can't play is its alt, never a video's failure tile cropped to the sticker's box.
                return try await AVURLAsset(url: url).load(.isPlayable) ? .video(url) : .alt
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
    /// Its first frame, decoded already.
    let still: UIImage?
    let plays: Bool
    @State private var frame: CGImage?

    var body: some View {
        Group {
            if let frame {
                Image(decorative: frame, scale: 1).resizable().scaledToFit()
            } else if let still {
                Image(uiImage: still).resizable().scaledToFit()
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
    /// "21:04", on its failure tile.
    var time: String?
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
                MediaFailed(isVideo: true, text: "Couldn’t play this video", open: open, time: time, radius: radius)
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
