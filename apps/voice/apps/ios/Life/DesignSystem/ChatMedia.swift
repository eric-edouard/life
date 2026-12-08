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
/// kept, a spinner on its tile until the bytes come, a short "Couldn't load" when they can't; a voice note as its line and transcript; any other file as its
/// glyph, name and size in the network's bubble. One the Mac doesn't hold says so, with the app that has it.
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
    /// A voice note: "Voice message, 0:08", and its words.
    var voice: (line: String, transcript: String?)?
    /// The app that holds the file, when the Mac doesn't.
    var open: (label: String, url: URL)?

    @State private var image: UIImage?

    var body: some View {
        Group {
            if !isPresent {
                bubble { notOnMac }
            } else if kind == .photo || kind == .video {
                media
            } else {
                bubble { row }
            }
        }
        .messageSide(isMine: isMine)
        .task(id: thumb) { image = thumb.flatMap(UIImage.init(data:)) }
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
                    .clipShape(shape)
                    .transition(.opacity)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(kind == .video ? "Video" : "Photo")
                    .accessibilityAddTraits(.isImage)
            } else if hasFailed {
                bubble { unloaded }
            } else {
                Spinner()
                    .frame(width: Metrics.Chat.thumb * 0.75, height: Metrics.Chat.thumb * 0.75)
                    .background(Palette.tint, in: shape)
                    .accessibilityLabel(kind == .video ? "Video, loading" : "Photo, loading")
            }
        }
        .motion(Motion.standard, value: image != nil)
    }

    /// A photo or video whose thumb couldn't be read: said, with the app that holds it when there is one.
    private var unloaded: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(kind.mark, size: Metrics.Chat.badge)
                Text(kind == .video ? "Couldn't load the video" : "Couldn't load the photo").font(.lineStrong)
            }
            if let open {
                Link(UICopy.openChat(open.label), destination: open.url).font(.line).foregroundStyle(Palette.ai)
            }
        }
    }

    private var row: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if let voice {
                HStack(spacing: Metrics.Spacing.xs) {
                    Glyph(.wave, size: Metrics.Chat.badge)
                    Text(voice.line).font(.lineStrong)
                }
                if let transcript = voice.transcript {
                    Text(transcript).opacity(Metrics.Opacity.dim).fixedSize(horizontal: false, vertical: true)
                }
            } else {
                HStack(spacing: Metrics.Spacing.s) {
                    Glyph(kind.mark).frame(width: Metrics.disc, height: Metrics.disc)
                        .background(look.quoteTint, in: .rect(cornerRadius: Metrics.Radius.control))
                    VStack(alignment: .leading, spacing: 0) {
                        Text(name).font(.lineStrong).lineLimit(2)
                        if let size { Text(size.formatted(.byteCount(style: .file))).opacity(Metrics.Opacity.dim) }
                    }
                }
            }
        }
    }

    private var notOnMac: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(kind.mark, size: Metrics.Chat.badge)
                Text("Not on your Mac").font(.lineStrong)
            }
            if let open {
                Link(UICopy.openChat(open.label), destination: open.url).font(.line).foregroundStyle(Palette.ai)
            }
        }
    }
}

/// A video's play mark on its thumb: white on a dark disc, read on any picture.
private struct PlayDisc: View {
    var body: some View {
        Glyph(.play, size: Metrics.Chat.playDisc / 2).foregroundStyle(.white)
            .frame(width: Metrics.Chat.playDisc, height: Metrics.Chat.playDisc)
            .background(.black.opacity(Metrics.Opacity.dim), in: .circle)
            .accessibilityHidden(true)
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
    /// The form the phone asks for (`sticker.format`, set by the Mac from the file's type).
    enum Format { case image, video, lottie, unknown }

    let format: Format
    /// Its emoji, shown when it can't be drawn.
    let alt: String
    /// The file's token: its page's temp file for a video sticker.
    let token: String
    /// Reads one form of the file (`full`, `playable`, `lottie`).
    let read: (_ form: String) async throws -> Data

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
        .motion(Motion.standard, value: shown == nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Sticker \(alt)")
        .task(id: token) { shown = await load() }
    }

    private var altView: some View {
        Text(alt).font(.greeting).minimumScaleFactor(0.5)
    }

    private func load() async -> Shown {
        do {
            switch format {
            case .image: return .image(try await read("full"))
            case .lottie: return .lottie(try LottieAnimation.from(data: try await read("lottie")))
            case .video:
                guard let pageID else { return .alt }
                return .video(
                    try await PageTempFiles.shared.file(token, named: "sticker.mp4", page: pageID) {
                        try await read("playable")
                    })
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
/// Its first frame, still, when animated images are off; a play mark on its tile when the file can't play.
struct LoopingVideo: View {
    let url: URL
    @Environment(\.accessibilityPlayAnimatedImages) private var playsAnimated
    @State private var isPlayable: Bool?

    var body: some View {
        Group {
            switch isPlayable {
            case true?: LoopingPlayer(url: url, isPlaying: playsAnimated)
            case false?:
                Glyph(.play, size: Metrics.disc).foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
            case nil: Color.clear
            }
        }
        .accessibilityHidden(true)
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
