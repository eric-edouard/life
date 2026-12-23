import LifeTransport
import LifeWire
import AVFoundation
import ImageIO
import LifeUI
import Lottie
import SwiftUI
import UIKit

/// A file in a chat (§10.4): a photo or a video as its thumb, filling a tile sized from its data (`ChatTile`), its
/// tint alone until the bytes come, the same tile saying so when they can't or the Mac never got them; any other file as its
/// glyph, name and size in the network's bubble (a voice note is `VoiceNoteBubble`). One the Mac doesn't hold says so, with the app that has it.
struct FileBubble: View {
    let kind: FileKind
    let name: String
    var size: Int?
    let look: ChatLook
    var isMine = false
    var isFirstOfRun = true
    var isLastOfRun = true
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
    internal var isHighlighted: Bool = false
    /// Its tile's size, from its message's data (`ChatTile`): the same before, while and after its thumb loads.
    var tile = CGSize(width: Metrics.Chat.thumb, height: Metrics.Chat.thumb)

    @State private var loadedImage: UIImage?
    private var image: UIImage? { decodedThumb ?? loadedImage }

    var body: some View {
        if isCaptioned {
            media.task(id: thumb) {
                if let thumb { loadedImage = await ImageDecoding.image(thumb, maxPixels: Thumbnails.maxPixels) }
            }
        } else {
            Group {
                if kind == .photo || kind == .video {
                    media.overlay { messageHighlight(shape, isHighlighted) }
                } else if !isPresent {
                    bubble { CouldntShow(text: PhoneCopy.notOnYourComputer, open: open) }
                } else {
                    bubble { row }
                }
            }
            .messageSide(isMine: isMine)
            .task(id: thumb) {
                if let thumb { loadedImage = await ImageDecoding.image(thumb, maxPixels: Thumbnails.maxPixels) }
            }
        }
    }

    private func bubble(@ViewBuilder _ content: () -> some View) -> some View {
        MessageBubble(
            tone: isMine ? .sent : .theirs, look: look, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun
        ) { content() }
        .font(.line)
        .overlay { messageHighlight(shape, isHighlighted) }
    }

    private var shape: UnevenRoundedRectangle {
        look.bubble(isMine: isMine, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun)
    }

    /// A photo or video: its tile at `tile`'s size whatever it shows (loading, the picture filling it, or why it
    /// can't), so its row never changes height as it loads (`ChatTile`).
    private var media: some View {
        ZStack {
            Palette.tint
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
                    .frame(width: tile.width, height: tile.height).clipped()
                    .overlay(alignment: .topTrailing) { if kind == .video { PlayDisc() } }
                    .transition(.opacity)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(kind == .video ? GlanceCopy.video : GlanceCopy.photo)
                    .accessibilityAddTraits(.isImage)
            } else if hasFailed || !isPresent {
                let text =
                    !isPresent
                    ? PhoneCopy.notOnYourComputer
                    : failedWords ?? (kind == .video ? "Couldn’t load this video" : "Couldn’t load this photo")
                if isCaptioned {
                    CouldntShow(text: text, open: open).padding(Metrics.Spacing.s)
                } else {
                    MediaFailed(
                        isVideo: kind == .video, text: text, open: open, radius: ChatLook.radius, isInTile: true)
                }
            } else {
                // Only the tint while the thumb comes (it is read ahead, so rarely for long): no spinner in every tile.
                Color.clear.accessibilityElement()
                    .accessibilityLabel(kind == .video ? "Video, loading" : "Photo, loading")
            }
        }
        .frame(width: tile.width, height: tile.height)
        .overlay(alignment: .bottomTrailing) { if let time, !isCaptioned { MediaTime(time: time) } }
        // A caption's bubble clips it to its own corners.
        .clipShape(isCaptioned ? AnyShape(.rect) : AnyShape(shape))
        .contentShape(.rect)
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
