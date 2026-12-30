import AVFoundation
import LifeTransport
import LifeWire
import LifeUI
import PhotosUI
import Sharing
import SwiftUI
import UniformTypeIdentifiers

/// A photo or file he picked for his next ask: it waits in the field's tray, uploading to Life's Mac from the moment he
/// picks it (`Uploads`), until he sends it or removes it. Read and encoded off the main actor: ten large photos would
/// hitch the field.
nonisolated struct AskAttachment: Identifiable, Equatable {
    let name: String
    let type: UTType
    /// A picture's small copy for its tile; any other file shows its name and size.
    let thumbnail: UIImage?
    /// A photo's or video's picture as its message will show it (`Thumbnails.maxPixels`), there before he sends it.
    let picture: UIImage?
    /// Its file on the phone, never held in memory, and how its upload goes.
    let upload: Upload

    var id: UUID { upload.id }

    static func == (a: Self, b: Self) -> Bool { a.id == b.id }

    /// The file once Life's Mac holds it: what his ask carries.
    @MainActor var sent: ThreadFile? { upload.sent }
    /// Why it could not go, in plain words; a tap tries again.
    @MainActor var failure: String? { upload.failure }
    @MainActor var isUploading: Bool { sent == nil && failure == nil }
    var mime: String { type.preferredMIMEType ?? "application/octet-stream" }
    var isImage: Bool { type.conforms(to: .image) }
    var size: String { ByteCountFormatter.string(fromByteCount: Int64(upload.byteCount), countStyle: .file) }
    var outboundFile: PluginChat.OutboundFile? {
        upload.file.map { PluginChat.OutboundFile(url: $0, name: name, type: mime) }
    }

    /// Marks this attachment ready locally without uploading ahead of time (side chat sends it as multipart).
    @MainActor func markReadyLocal() {
        upload.markReady(as: ThreadFile(id: upload.id.uuidString, name: name, type: mime, size: upload.byteCount))
    }

    #if DEBUG
        @MainActor static func demo(name: String, type: UTType, byteCount: Int, thumbnail: UIImage? = nil) -> Self {
            let mime = type.preferredMIMEType ?? "application/octet-stream"
            let file = ThreadFile(id: UUID().uuidString, name: name, type: mime, size: byteCount)
            return Self(
                name: name, type: type, upload: Upload(sent: file, byteCount: byteCount),
                thumbnail: thumbnail, picture: thumbnail)
        }
    #endif

    private init(name: String, type: UTType, upload: Upload, thumbnail: UIImage?, picture: UIImage?) {
        (self.name, self.type, self.upload) = (name, type, upload)
        (self.thumbnail, self.picture) = (thumbnail, picture)
    }

    private init(name: String, type: UTType, file: URL, thumbnail: UIImage?, picture: UIImage?) {
        (self.name, self.type, self.upload) = (name, type, Upload(file: file))
        (self.thumbnail, self.picture) = (thumbnail, picture)
    }

    /// A chat's message keeps its picture from his tap: its bubble has it, then the message that takes its place.
    @MainActor func keepPicture() {
        if let sent, let picture { Thumbnails.keep(picture, for: sent.id) }
    }

    /// A file of a Send given back to his composer (`ReturnedSend`): already on Life's Mac, its picture from the copy
    /// the phone kept at upload when it still has it, decoded at tile size (ten 3072 px photos given back on the main
    /// actor must not freeze the composer).
    @MainActor init(returned file: ThreadFile) {
        let kept = LifeStore.keptFile(file)
        (name, type) = (file.name, UTType(mimeType: file.type) ?? .data)
        upload = Upload(
            sent: file,
            byteCount: (try? kept.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? file.size ?? 0)
        thumbnail = file.isImage ? ImageDecoding.imageNow(at: kept, maxPixels: Self.thumbPixels) : nil
        picture = Thumbnails.image(file.id)
    }

    /// A photo goes as a JPEG at 0.8, its long edge at most 3072 px (never enlarged): about 1 MB, small text in a
    /// photographed page still readable.
    @concurrent static func photo(_ image: UIImage, named name: String = "Photo.jpg") async throws -> Self {
        let pixels = CGSize(width: image.size.width * image.scale, height: image.size.height * image.scale)
        let shrink = min(1, longEdge / max(pixels.width, pixels.height, 1))
        let size = CGSize(width: (pixels.width * shrink).rounded(), height: (pixels.height * shrink).rounded())
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        let drawn = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        guard let data = drawn.jpegData(compressionQuality: 0.8) else { throw CocoaError(.fileReadCorruptFile) }
        let file = try Uploads.newFile()
        do { try data.write(to: file) } catch {
            try? FileManager.default.removeItem(at: file)
            throw error
        }
        return Self(
            name: name, type: .jpeg, file: file, thumbnail: thumbnail(of: drawn),
            picture: ImageDecoding.imageNow(at: file, maxPixels: Thumbnails.maxPixels))
    }

    static let longEdge: CGFloat = 3072

    /// What was read of several items; the others are left out.
    struct Batch {
        fileprivate(set) var attachments: [AskAttachment] = []
        /// One was left out because the phone's disk is full.
        fileprivate(set) var isPhoneFull = false
    }

    private static func batch<Item>(_ items: [Item], _ read: (Item) async throws -> Self) async -> Batch {
        var batch = Batch()
        for item in items {
            do { batch.attachments.append(try await read(item)) } catch {
                batch.isPhoneFull = batch.isPhoneFull || error.isOutOfSpace
            }
        }
        return batch
    }

    /// Files from Files, each copied inside its security scope.
    @concurrent static func files(at urls: [URL]) async -> Batch { await batch(urls) { try await file(at: $0) } }

    /// What he shared from another app: a picture shrunk from its file as a picked photo is, any other file as it is.
    @concurrent static func shared(at urls: [URL]) async -> Batch {
        await batch(urls) { url in
            guard UTType(filenameExtension: url.pathExtension)?.conforms(to: .image) == true else {
                return try await file(at: url)
            }
            guard let image = await ImageDecoding.image(at: url, maxPixels: Int(longEdge)) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            return try await photo(image, named: url.deletingPathExtension().lastPathComponent + ".jpg")
        }
    }

    @concurrent private static func file(at url: URL) async throws -> Self {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        // A folder is no file to send. A copy on the same disk is a clone: nothing is written, whatever its size.
        guard try url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == false else {
            throw CocoaError(.fileReadUnknown)
        }
        let copy = try Uploads.newFile()
        do { try FileManager.default.copyItem(at: url, to: copy) } catch {
            try? FileManager.default.removeItem(at: copy)
            throw error
        }
        let type = UTType(filenameExtension: url.pathExtension) ?? .data
        let isPicture = type.conforms(to: .image)
        return Self(
            name: url.lastPathComponent, type: type, file: copy,
            thumbnail: isPicture ? ImageDecoding.imageNow(at: copy, maxPixels: thumbPixels) : nil,
            picture: isPicture
                ? ImageDecoding.imageNow(at: copy, maxPixels: Thumbnails.maxPixels)
                : type.conforms(to: .movie) ? await firstFrame(of: url) : nil)
    }

    private static func firstFrame(of video: URL) async -> UIImage? {
        let frames = AVAssetImageGenerator(asset: AVURLAsset(url: video))
        frames.appliesPreferredTrackTransform = true
        frames.maximumSize = CGSize(width: Thumbnails.maxPixels, height: Thumbnails.maxPixels)
        do {
            return UIImage(cgImage: try await frames.image(at: .zero).image)
        } catch {
            return nil
        }
    }

    /// The screen as he sees it now (the app's window; the keyboard is its own window and stays out), as a photo.
    @MainActor static func currentScreen() async -> Self? {
        let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
        guard let window else { return nil }
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
        }
        return try? await photo(image, named: "Screen.jpg")
    }

    /// Picks from the photo library, in the order he chose them.
    @concurrent static func photos(_ items: [PhotosPickerItem]) async -> Batch {
        await batch(items) { item in
            guard let data = try await item.loadTransferable(type: Data.self), let image = UIImage(data: data) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            return try await photo(image)
        }
    }

    private static let thumbPixels = Int(Metrics.attachTile * Metrics.Attachment.thumbMultiplier)

    private static func thumbnail(of image: UIImage) -> UIImage? {
        image.preparingThumbnail(
            of: CGSize(
                width: Metrics.attachTile * Metrics.Attachment.thumbMultiplier,
                height: Metrics.attachTile * Metrics.Attachment.thumbMultiplier))
    }
}

/// The tray over the field's words, as Claude's app draws it: each photo a rounded square, each other file a card with
/// its name and size, each with its remove disc; a spinner while it uploads, the reason and a retry if it failed. It
/// scrolls sideways past the field's width.

/// The photos and files of his sent ask, over his words: the phone's copy, else Life's, each opening in Quick Look.

struct SentFileTile: View {

    let file: ThreadFile
    var siblings: [ThreadFile] = []
    var source: SentFiles.Source = .ask
    @Environment(LifeStore.self) private var life: LifeStore?
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    /// With its file's id: a tile reused for another file never keeps the last one's photo.
    @State private var loaded: (id: String, image: UIImage)?
    @State private var zoomScope = UUID()
    /// Decoded once while the app runs (`Thumbnails`) for Life's thread; side chat keeps thumbs only in memory here.
    private var thumbnail: UIImage? {
        if let hit = loaded.flatMap({ $0.id == file.id ? $0.image : nil }) { return hit }
        if case .ask = source { return Thumbnails.image(file.id) }
        return nil
    }

    private func itemSource(for target: ThreadFile) -> FileItem.Source {
        switch source {
        case .ask: .ask(target)
        case .pluginChat: .pluginChat(target)
        }
    }

    var body: some View {
        Button {
            let presentation: FilePresentation
            if file.isImage {
                let images = siblings.filter(\.isImage)
                if images.count > 1, let initialIndex = images.firstIndex(where: { $0.id == file.id }) {
                    let items = images.map { sibling in
                        FileItem(
                            name: sibling.name,
                            source: itemSource(for: sibling),
                            preview: sibling.id == file.id
                                ? thumbnail : (source.isAsk ? Thumbnails.image(sibling.id) : nil)
                        )
                    }
                    presentation = FilePresentation(items: items, initialIndex: initialIndex)
                } else {
                    presentation = FilePresentation(name: file.name, source: itemSource(for: file), preview: thumbnail)
                }
            } else {
                presentation = FilePresentation(name: file.name, source: itemSource(for: file))
            }
            door?.open(.file(presentation), zoom: .from(zoomID(zoomScope, file.id)))
        } label: {
            Group {
                if file.isImage {
                    ZStack {
                        Palette.tint
                        if let thumbnail {
                            Image(uiImage: thumbnail).resizable().scaledToFill()
                        } else {
                            VStack(spacing: Metrics.Spacing.xs) {
                                Glyph(.photo, size: Metrics.Attachment.fileGlyph)
                                Text(file.name).font(.meta).lineLimit(2).truncationMode(.middle)
                            }
                            .foregroundStyle(Palette.muted).padding(Metrics.Spacing.s)
                        }
                    }
                    .frame(
                        width: Metrics.attachTile * Metrics.Attachment.sentImageMultiplier,
                        height: Metrics.attachTile * Metrics.Attachment.sentImageMultiplier)
                } else {
                    HStack(spacing: Metrics.Spacing.s) {
                        Glyph(.doc, size: Metrics.Attachment.fileGlyph).foregroundStyle(Palette.muted)
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                            Text(file.name).font(.bodyStrong).accessibleLineLimit()
                                .truncationMode(.middle)
                            if let size = file.size {
                                Text(ByteCountFormatter.string(fromByteCount: Int64(size), countStyle: .file))
                                    .font(.meta).foregroundStyle(Palette.muted)
                            }
                        }
                    }
                    .padding(Metrics.Spacing.m)
                    .frame(maxWidth: Metrics.attachTile * Metrics.Attachment.sentFileMaxMultiplier, alignment: .leading)
                    .background(Palette.tint)
                }
            }
            .clipShape(.rect(cornerRadius: Metrics.Radius.block, style: .continuous))
        }
        .buttonStyle(.plain)
        .pageZoomSource(zoomID(zoomScope, file.id))
        .accessibilityLabel(file.name)
        .task(id: file.id) {
            guard file.isImage, thumbnail == nil else { return }
            switch source {
            case .ask:
                guard let kept = await life?.fileOnPhone(file),
                    let image = await ImageDecoding.image(
                        at: kept, maxPixels: Int(Metrics.attachTile * Metrics.Attachment.sentThumbMultiplier))
                else { return }
                Thumbnails.keep(image, for: file.id)
                loaded = (file.id, image)
            case .pluginChat(let loadImage):
                if let image = await loadImage(file) {
                    loaded = (file.id, image)
                }
            }
        }
    }
}
