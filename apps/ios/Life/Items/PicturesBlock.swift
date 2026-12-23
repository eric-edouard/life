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
        let ref = "life:file:file_" + String(repeating: "0", count: 64)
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
    private var made: [ThreadFile] { refs.compactMap(ThreadFile.madePicture) }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            ForEach(made) { MadePicture(file: $0, sample: samplePicture) }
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
                                zoomFrom: zoomID(zoomScope, ref))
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

/// A picture an agent made: large, at its own shape, a tap for the full page.
private struct MadePicture: View {
    let file: ThreadFile
    var sample: UIImage?
    @Environment(LifeStore.self) private var life: LifeStore?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    /// With its file's id: a view reused for another picture never keeps the last one.
    @State private var loaded: (id: String, image: UIImage)?
    @State private var isGone = false
    @State private var zoomScope = UUID()

    private static let maxPixels = 2048

    private var key: String { "made-\(file.id)" }
    private var image: UIImage? {
        sample ?? loaded.flatMap { $0.id == file.id ? $0.image : nil } ?? Thumbnails.image(key)
    }

    var body: some View {
        Button {
            door?.open(
                .file(FilePresentation(name: "Picture", source: .ask(file), preview: image)),
                zoomFrom: zoomID(zoomScope, file.id))
        } label: {
            Group {
                if let image {
                    // Narrower when very tall, so it is never taller than a phone is wide; the full page shows it whole.
                    Image(uiImage: image).resizable().scaledToFit()
                        .frame(maxWidth: Metrics.phoneWidth * image.size.width / image.size.height)
                } else {
                    ZStack {
                        Palette.tint
                        if isGone {
                            VStack(spacing: Metrics.Spacing.xs) {
                                Glyph(.photo, size: Metrics.Attachment.fileGlyph)
                                Text("Life couldn’t open this picture.").font(.meta)
                            }
                            .foregroundStyle(Palette.muted).padding(Metrics.Spacing.s)
                        } else {
                            Spinner(size: .small)
                        }
                    }
                    .aspectRatio(1, contentMode: .fit)
                }
            }
            .clipShape(.rect(cornerRadius: Metrics.Radius.block, style: .continuous))
        }
        .buttonStyle(.plain)
        .allowsHitTesting(image != nil)  // not `disabled`, which would fade the words that say why
        .frame(maxWidth: .infinity, alignment: .leading)
        .pageZoomSource(zoomID(zoomScope, file.id))
        .accessibilityLabel(isGone ? "Life couldn’t open this picture." : "Picture")
        // Again once his computer is back in reach.
        .task(id: "\(file.id) \(life?.isOutOfReach == true)") { await load() }
    }

    private func load() async {
        guard image == nil else { return }
        isGone = false
        var decoded: UIImage?
        if let kept = await life?.fileOnPhone(file) {
            decoded = await ImageDecoding.image(at: kept, maxPixels: Self.maxPixels)
        }
        guard !Task.isCancelled else { return }
        guard let decoded else {
            isGone = true
            return
        }
        Thumbnails.keep(decoded, for: key)
        loaded = (file.id, decoded)
    }
}
