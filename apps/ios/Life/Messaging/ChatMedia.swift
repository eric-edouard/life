import LifeWire
import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

// What a chat message carries besides words (§10.4): its files, stickers and GIFs. Bytes stay in memory; only a video
// that needs a URL goes to its page's temp file (`PageTempFiles`), deleted when the page closes. Under the setting that
// stops animated images (`accessibilityPlayAnimatedImages`), stickers and loops hold their first frame.

/// A file in a chat (§10.4): a photo or a video as its thumb, filling a tile sized from its data (`ChatTile`), its tint
/// alone until the bytes come, the same tile saying so when they can't or the Mac never got them; any other file as its
/// glyph, name and size in the network's bubble (a voice note is `VoiceNoteBubble`). One the Mac doesn't hold says so, with the app that has it.

/// A message's time on its picture (a bare photo, a video, a sticker), as WhatsApp lays it: white on a dark capsule in
/// the corner. It sits on the picture, not the page, so it is the same in both themes.

/// A photo or video Life can't show, as its own tile (the loading tile's shape and fill, in both themes): its mark
/// struck through, a short line that wraps, its time, and the app that holds it (`ChatOpenLink`) when there is one.

/// A video's play mark on its thumb: a white mark on clear glass, as Photos draws it. It sits on the picture, not the
/// page, so it is the same in both themes.

/// A document the Mac never got, or a captioned photo or video Life can't show (a bare one is `MediaFailed`): the alert
/// mark, what went wrong on one line after it, and the app that holds it (`ChatOpenLink`) when there is one.

extension FileKind {
    /// Its mark in a chat's file bubble.
    var mark: Glyph.Mark {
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

/// An image from its bytes, its frames played by ImageIO when it has several (GIF, APNG, WebP) and `plays`; its first
/// frame otherwise.

/// Stops an ImageIO animation from outside its block.
final class FrameRun {
    var isStopped = false
}

/// A short video played muted, round and round (`AVPlayerLooper`): a GIF or a video sticker, from its page's temp file.
/// Its first frame, still, when animated images are off; when the file can't play, says so in a bubble fitted to its
/// words, with the app that holds it.

struct LoopingPlayer: UIViewRepresentable {
    let url: URL
    let isPlaying: Bool
    var fills = false

    func makeUIView(context: Context) -> PlayerView {
        let view = PlayerView()
        view.playerLayer?.videoGravity = fills ? .resizeAspectFill : .resizeAspect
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
        var playerLayer: AVPlayerLayer? { layer as? AVPlayerLayer }

        override init(frame: CGRect) {
            super.init(frame: frame)
            player.isMuted = true
            player.preventsDisplaySleepDuringVideoPlayback = false
            playerLayer?.player = player
        }

        required init?(coder: NSCoder) { nil }
    }
}
