import LifeNavigation
import LifeTransport
import LifeWire
import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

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
