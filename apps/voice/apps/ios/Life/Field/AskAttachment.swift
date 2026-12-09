import LifeConnector
import LifeUI
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// A photo or file he picked for his next ask: it waits in the field's tray, uploading to Life's Mac from the moment he
/// picks it (each on its own, side by side, while he types), until he sends it or removes it. Read and encoded off the
/// main actor: ten large photos would hitch the field.
nonisolated struct AskAttachment: Identifiable, Equatable {
    let id = UUID()
    let name: String
    let type: UTType
    /// Its bytes until Life's Mac holds them (kept after a failure, for the retry): up to 25 MB each, so freed once sent.
    var data: Data?
    let byteCount: Int
    /// A picture's small copy for its tile; any other file shows its name and size.
    let thumbnail: UIImage?
    /// The file once Life's Mac holds it: what his ask carries.
    var sent: ThreadFile?
    /// Why it could not go, in plain words; a tap tries again.
    var failure: String?

    /// Life takes a file up to this size.
    static let largest = 25 * 1024 * 1024
    /// How many go with one ask.
    static let most = 10

    /// Its bytes are its id's: comparing them on each keystroke would cost up to 25 MB a file.
    static func == (a: Self, b: Self) -> Bool { (a.id, a.sent, a.failure) == (b.id, b.sent, b.failure) }

    var isUploading: Bool { sent == nil && failure == nil }
    var mime: String { type.preferredMIMEType ?? "application/octet-stream" }
    var size: String { ByteCountFormatter.string(fromByteCount: Int64(byteCount), countStyle: .file) }

    init(name: String, type: UTType, data: Data, thumbnail: UIImage?) {
        (self.name, self.type, self.data, self.byteCount, self.thumbnail) = (name, type, data, data.count, thumbnail)
    }

    /// A file of a Send given back to his composer (`ReturnedSend`): already on Life's Mac, its picture from the copy
    /// the phone kept at upload when it still has it.
    init(returned file: ThreadFile) {
        let kept = LifeStore.keptFile(file)
        (name, type, sent) = (file.name, UTType(mimeType: file.type) ?? .data, file)
        byteCount = (try? kept.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? file.size ?? 0
        thumbnail = file.isImage ? UIImage(contentsOfFile: kept.path).flatMap(Self.thumbnail(of:)) : nil
    }

    /// A photo goes as a JPEG at 0.8, its long edge at most 3072 px (never enlarged): about 1 MB, small text in a
    /// photographed page still readable.
    @concurrent static func photo(_ image: UIImage, named name: String = "Photo.jpg") async -> AskAttachment? {
        let pixels = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        let shrink = min(1, longEdge / max(pixels.width, pixels.height, 1))
        let size = CGSize(width: (pixels.width * shrink).rounded(), height: (pixels.height * shrink).rounded())
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        let drawn = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        guard let data = drawn.jpegData(compressionQuality: 0.8) else { return nil }
        return AskAttachment(name: name, type: .jpeg, data: data, thumbnail: thumbnail(of: drawn))
    }

    static let longEdge: CGFloat = 3072

    /// Files from Files, each read inside its security scope; an unreadable one is left out.
    @concurrent static func files(at urls: [URL]) async -> [AskAttachment] { urls.compactMap(file(at:)) }

    private static func file(at url: URL) -> AskAttachment? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url) else { return nil }
        let type = UTType(filenameExtension: url.pathExtension) ?? .data
        let image = type.conforms(to: .image) ? UIImage(data: data) : nil
        return AskAttachment(
            name: url.lastPathComponent, type: type, data: data, thumbnail: image.flatMap(thumbnail(of:)))
    }

    /// The screen as he sees it now (the app's window; the keyboard is its own window and stays out), as a photo.
    @MainActor static func currentScreen() async -> AskAttachment? {
        let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
        guard let window else { return nil }
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
        }
        return await photo(image, named: "Screen.jpg")
    }

    /// Picks from the photo library, in the order he chose them.
    @concurrent static func photos(_ items: [PhotosPickerItem]) async -> [AskAttachment] {
        var picked: [AskAttachment] = []
        for item in items {
            if let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data),
                let photo = await photo(image)
            {
                picked.append(photo)
            }
        }
        return picked
    }

    private static func thumbnail(of image: UIImage) -> UIImage? {
        image.preparingThumbnail(of: CGSize(width: Metrics.attachTile * 3, height: Metrics.attachTile * 3))
    }
}

/// The tray over the field's words, as Claude's app draws it: each photo a rounded square, each other file a card with
/// its name and size, each with its remove disc; a spinner while it uploads, the reason and a retry if it failed. It
/// scrolls sideways past the field's width.
struct AttachmentTray: View {
    @Binding var attachments: [AskAttachment]
    let retry: (AskAttachment.ID) -> Void

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: Metrics.Spacing.s) {
                ForEach(attachments) { attachment in
                    tile(attachment)
                        .overlay { state(attachment) }
                        .overlay(alignment: .topTrailing) { remove(attachment) }
                        .transition(.scale(scale: 0.6).combined(with: .opacity))
                }
            }
            .padding(.top, Metrics.Spacing.m).padding(.horizontal, Metrics.Spacing.m)
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
    }

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: Metrics.Radius.block, style: .continuous)
    }

    @ViewBuilder private func tile(_ attachment: AskAttachment) -> some View {
        Group {
            if let thumbnail = attachment.thumbnail {
                Image(uiImage: thumbnail).resizable().scaledToFill()
                    .frame(width: Metrics.attachTile, height: Metrics.attachTile)
            } else {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Glyph(.doc, size: 20).foregroundStyle(Palette.muted)
                    Spacer(minLength: 0)
                    Text(attachment.name).font(.bodyStrong).lineLimit(2).truncationMode(.middle)
                    Text(attachment.size).font(.meta).foregroundStyle(Palette.muted)
                }
                .padding(Metrics.Spacing.m)
                .frame(width: Metrics.attachTile * 1.6, height: Metrics.attachTile, alignment: .leading)
                .background(Palette.tint)
            }
        }
        .clipShape(shape)
        .opacity(attachment.isUploading || attachment.failure != nil ? Metrics.Opacity.dim : 1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(attachment.name)
        .accessibilityValue(attachment.failure ?? (attachment.isUploading ? "Uploading" : ""))
    }

    @ViewBuilder private func state(_ attachment: AskAttachment) -> some View {
        if attachment.isUploading {
            Spinner().foregroundStyle(Palette.fg)
        } else if let failure = attachment.failure {
            Button {
                retry(attachment.id)
            } label: {
                Glyph(.undo, size: 18).foregroundStyle(Palette.fg)
                    .frame(maxWidth: .infinity, maxHeight: .infinity).contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Try again: \(failure)")
        }
    }

    private func remove(_ attachment: AskAttachment) -> some View {
        Button {
            Motion.animate { attachments.removeAll { $0.id == attachment.id } }
        } label: {
            Glyph(.close, size: 10).foregroundStyle(Palette.fg)
                .frame(width: Metrics.attachRemove, height: Metrics.attachRemove)
                .floatingGlass(in: .circle)
                .padding(Metrics.Spacing.xs)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget, alignment: .topTrailing)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Remove \(attachment.name)")
    }
}

/// The photos and files of his sent ask, over his words: the phone's copy, else Life's, each opening in Quick Look.
struct SentFiles: View {
    let files: [ThreadFile]

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: Metrics.Spacing.s) {
                ForEach(files) { SentFileTile(file: $0) }
            }
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        .defaultScrollAnchor(.trailing)
        .fixedSize(horizontal: files.count < 3, vertical: false)
    }
}

private struct SentFileTile: View {
    let file: ThreadFile
    @Environment(LifeStore.self) private var life: LifeStore?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var thumbnail: UIImage?
    @State private var zoomScope = UUID()

    var body: some View {
        Button {
            door?.open(
                .file(FilePresentation(name: file.name, source: .ask(file))), zoomFrom: zoomID(zoomScope, file.id))
        } label: {
            Group {
                if file.isImage {
                    ZStack {
                        Palette.tint
                        if let thumbnail { Image(uiImage: thumbnail).resizable().scaledToFill() }
                    }
                    .frame(width: Metrics.attachTile * 1.4, height: Metrics.attachTile * 1.4)
                } else {
                    HStack(spacing: Metrics.Spacing.s) {
                        Glyph(.doc, size: 20).foregroundStyle(Palette.muted)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(file.name).font(.bodyStrong).lineLimit(1).truncationMode(.middle)
                            if let size = file.size {
                                Text(ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file))
                                    .font(.meta).foregroundStyle(Palette.muted)
                            }
                        }
                    }
                    .padding(Metrics.Spacing.m)
                    .frame(maxWidth: Metrics.attachTile * 2.5, alignment: .leading)
                    .background(Palette.tint)
                }
            }
            .clipShape(.rect(cornerRadius: Metrics.Radius.block, style: .continuous))
        }
        .buttonStyle(.plain)
        .pageZoomSource(zoomID(zoomScope, file.id))
        .accessibilityLabel(file.name)
        .task(id: file.id) {
            let kept = await life?.fileOnPhone(file)
            if file.isImage, let kept, let image = UIImage(contentsOfFile: kept.path) {
                thumbnail = await image.byPreparingThumbnail(
                    ofSize: CGSize(width: Metrics.attachTile * 4, height: Metrics.attachTile * 4))
            }
        }
    }
}
