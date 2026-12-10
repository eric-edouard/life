import LifeNavigation
import LifeTransport
import LifeWire
import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

struct FileBubble: View {
    let kind: FileKind
    let name: String
    var size: Int?
    let look: ChatLook
    var isMine = false
    /// A photo or video's thumb (`form=thumb`), nil until read.
    var thumb: Data?
    var decodedThumb: UIImage?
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

    @State private var loadedImage: UIImage?
    private var image: UIImage? { decodedThumb ?? loadedImage }

    var body: some View {
        if isCaptioned {
            media.task(id: thumb) { if let thumb { loadedImage = await ImageDecoding.image(thumb, maxPixels: 512) } }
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
            .task(id: thumb) { if let thumb { loadedImage = await ImageDecoding.image(thumb, maxPixels: 512) } }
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
                    .accessibilityLabel(kind == .video ? GlanceCopy.video : GlanceCopy.photo)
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
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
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
