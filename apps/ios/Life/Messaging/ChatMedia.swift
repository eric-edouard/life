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

/// Stops an ImageIO animation from outside its block.
final class FrameRun {
    var isStopped = false
}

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
