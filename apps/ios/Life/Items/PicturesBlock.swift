import LifeMessaging
import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

struct PicturesBlock: View {
    let refs: [String]
    @Environment(PartyBook.self) private var parties
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()

    var sampleParties: [String: Party]?
    var samplePicture: UIImage?

    static var catalogSample: some View {
        let ref = "life:file:file_" + String(repeating: "0", count: 64) + "#400x250"
        var sample = Self(refs: [Party.owner.ref, ref])
        sample.sampleParties = [Party.owner.ref: .owner]
        sample.samplePicture = UIGraphicsImageRenderer(size: CGSize(width: 400, height: 250)).image { context in
            UIColor(Palette.ai).setFill()
            context.fill(CGRect(x: 0, y: 0, width: 400, height: 250))
            UIColor(Palette.ok).setFill()
            context.cgContext.fillEllipse(in: CGRect(x: 130, y: 55, width: 140, height: 140))
        }
        return sample.disabled(true)
    }

    private func party(for ref: String) -> Party? {
        if let sampleParties { return sampleParties[ref] }
        return parties.byRef[ref]
    }

    /// Pictures an agent made, drawn large; every other ref is someone's face.
    private var made: [(ref: String, file: ThreadFile)] {
        refs.compactMap { ref in ThreadFile.madePicture(ref).map { (ref, $0) } }
    }

    var body: some View {
        let made = made
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            let allFiles = made.map(\.file)
            ForEach(made, id: \.file.id) {
                MadePicture(ref: $0.ref, file: $0.file, siblings: allFiles, sample: samplePicture)
            }
            if made.count < refs.count { faces }
        }
    }

    private var faces: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Metrics.Spacing.m) {
                ForEach(Array(refs.enumerated()), id: \.element) { index, ref in
                    if let party = party(for: ref) {
                        Button {
                            door?.open(
                                .profile(ProfilePresentation(ref: ref, name: party.name)),
                                zoom: .from(zoomID(zoomScope, ref)))
                        } label: {
                            VStack(spacing: Metrics.Spacing.xs) {
                                Face(
                                    party: party, size: index == 0 ? Metrics.Pictures.leadFace : Metrics.Pictures.face)
                                Text(party.name).font(.line).foregroundStyle(Palette.muted).accessibleLineLimit()
                            }
                            .frame(minWidth: Metrics.tapTarget)
                        }
                        .buttonStyle(.plain)
                        .pageZoomSource(zoomID(zoomScope, ref))
                    }
                }
            }
        }
    }
}

/// A picture an agent made: large, a tap for the full page, whole there when its tile cuts a very long one. Its room is
/// `ChatTile`'s, from the size Life sends with its ref: the same while it loads, once it fades in and when it can't, so
/// the thread never moves for it.
private struct MadePicture: View {
    let ref: String
    let file: ThreadFile
    var siblings: [ThreadFile] = []
    var sample: UIImage?
    @Environment(LifeStore.self) private var life: LifeStore?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.displayScale) private var displayScale
    /// With its file's id: a view reused for another picture never keeps the last one.
    @State private var loaded: (id: String, image: UIImage)?
    @State private var isGone = false
    @State private var zoomScope = UUID()

    /// The most pixels a side is decoded to: a very long picture stays light.
    private static let maxPixels: CGFloat = 2048

    private var key: String { "made-\(file.id)" }
    private var image: UIImage? {
        sample ?? loaded.flatMap { $0.id == file.id ? $0.image : nil } ?? Thumbnails.image(key)
    }
    private var tile: CGSize {
        let size = ThreadFile.pictureSize(ref)
        return ChatTile.size(width: size?.width, height: size?.height, side: Metrics.phoneWidth)
    }

    /// The longest side that fills the tile sharply, so many fit in the cache; the full page reads the file itself.
    private var drawnPixels: CGFloat {
        guard let size = ThreadFile.pictureSize(ref) else { return Self.maxPixels }
        let (width, height) = (CGFloat(size.width), CGFloat(size.height))
        let filling = max(tile.width / width, tile.height / height)
        return min(Self.maxPixels, max(width, height) * filling * displayScale)
    }

    var body: some View {
        // Read once a pass: the cache may let it go between two reads.
        let image = image
        Button {
            let presentation: FilePresentation
            if siblings.count > 1, let initialIndex = siblings.firstIndex(where: { $0.id == file.id }) {
                let items = siblings.map { sibling in
                    FileItem(
                        name: "Picture",
                        source: .ask(sibling),
                        preview: sibling.id == file.id ? image : Thumbnails.image("made-\(sibling.id)")
                    )
                }
                presentation = FilePresentation(items: items, initialIndex: initialIndex)
            } else {
                presentation = FilePresentation(name: "Picture", source: .ask(file), preview: image)
            }
            door?.open(.file(presentation), zoom: .from(zoomID(zoomScope, file.id)))
        } label: {
            Palette.tint
                .aspectRatio(tile.width / tile.height, contentMode: .fit)
                .frame(maxWidth: tile.width)
                .overlay {
                    if let image {
                        Image(uiImage: image).resizable().scaledToFill().accessibilityHidden(true)
                            .transition(Motion.fade)
                    } else if isGone {
                        VStack(spacing: Metrics.Spacing.xs) {
                            Glyph(.photo, size: Metrics.Attachment.fileGlyph)
                            Text("Life couldn’t open this picture.").font(.meta)
                        }
                        .foregroundStyle(Palette.muted).padding(Metrics.Spacing.s)
                        .transition(Motion.fade)
                    } else {
                        Spinner().foregroundStyle(Palette.fg).fadesIn(after: PageLoading.wait).transition(Motion.fade)
                    }
                }
                .clipShape(.rect(cornerRadius: Metrics.Radius.block, style: .continuous))
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .allowsHitTesting(image != nil)  // not `disabled`, which would fade the words that say why
        .frame(maxWidth: .infinity, alignment: .leading)
        .pageZoomSource(zoomID(zoomScope, file.id))
        .accessibilityLabel(isGone ? "Life couldn’t open this picture." : image == nil ? "Picture, loading" : "Picture")
        // Again once his computer is back in reach.
        .task(id: "\(file.id) \(life?.isOutOfReach == true)") { await load() }
    }

    private func load() async {
        guard image == nil else { return }
        Motion.animate { isGone = false }
        var decoded: UIImage?
        if let kept = await life?.fileOnPhone(file) {
            decoded = await ImageDecoding.image(at: kept, maxPixels: Int(drawnPixels))
        }
        guard !Task.isCancelled else { return }
        guard let decoded else {
            Motion.animate { isGone = true }
            return
        }
        Thumbnails.keep(decoded, for: key)
        Motion.animate { loaded = (file.id, decoded) }
    }
}
