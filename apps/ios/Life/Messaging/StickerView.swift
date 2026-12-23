import LifeNavigation
import LifeTransport
import LifeWire
import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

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
        case image(Data, UIImage), video(URL), lottie(LottieAnimation), alt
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

    @concurrent nonisolated private static func decoded(_ data: Data) async -> UIImage? {
        await ImageDecoding.image(data, maxPixels: 1024)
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
                // One that can't be decoded is its alt, never an empty box.
                guard let still = await Self.decoded(data) else { return .alt }
                return .image(data, still)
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
