import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// A photo or file he picked for his next ask: it waits in the field's tray until he sends it or removes it.
struct AskAttachment: Identifiable, Equatable {
    let id = UUID()
    let name: String
    let type: UTType
    let data: Data
    /// A picture's small copy for its tile; any other file shows its name and size.
    let thumbnail: UIImage?

    /// Life takes a file up to this size.
    static let largest = 25 * 1024 * 1024
    /// How many go with one ask.
    static let most = 10

    var size: String { ByteCountFormatter.string(fromByteCount: Int64(data.count), countStyle: .file) }

    static func == (a: AskAttachment, b: AskAttachment) -> Bool { a.id == b.id }

    /// A photo goes as a JPEG, its long edge at most 2048 pt.
    static func photo(_ image: UIImage, named name: String = "Photo.jpg") -> AskAttachment? {
        let scale = min(1, 2048 / max(image.size.width, image.size.height, 1))
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        let resized = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        guard let data = resized.jpegData(compressionQuality: 0.85) else { return nil }
        return AskAttachment(name: name, type: .jpeg, data: data, thumbnail: thumbnail(of: resized))
    }

    /// A file from Files, read inside its security scope; nil past `largest` or unreadable.
    static func file(at url: URL) -> AskAttachment? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard let data = try? Data(contentsOf: url), data.count <= largest else { return nil }
        let type = UTType(filenameExtension: url.pathExtension) ?? .data
        let image = type.conforms(to: .image) ? UIImage(data: data) : nil
        return AskAttachment(
            name: url.lastPathComponent, type: type, data: data, thumbnail: image.flatMap(thumbnail(of:)))
    }

    /// Picks from the photo library, loaded one by one in the order he chose them.
    static func photos(_ items: [PhotosPickerItem]) async -> [AskAttachment] {
        var picked: [AskAttachment] = []
        for item in items {
            if let data = try? await item.loadTransferable(type: Data.self), let image = UIImage(data: data),
                let photo = photo(image)
            {
                picked.append(photo)
            }
        }
        return picked
    }

    private static func thumbnail(of image: UIImage) -> UIImage? {
        image.preparingThumbnail(of: CGSize(width: attachTileSide, height: attachTileSide))
    }

    private static let attachTileSide = Metrics.attachTile * 3
}

/// The tray over the field's words: each photo a rounded tile, each other file a chip with its name and size, each
/// with its remove disc. It scrolls sideways past the field's width.
struct AttachmentTray: View {
    @Binding var attachments: [AskAttachment]

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: Metrics.Spacing.s) {
                ForEach(attachments) { attachment in
                    tile(attachment)
                        .overlay(alignment: .topTrailing) { remove(attachment) }
                        .transition(.scale(scale: 0.6).combined(with: .opacity))
                }
            }
            .padding(.top, Metrics.Spacing.m).padding(.trailing, Metrics.Spacing.s)
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
    }

    @ViewBuilder private func tile(_ attachment: AskAttachment) -> some View {
        let shape = RoundedRectangle(cornerRadius: Metrics.Radius.control, style: .continuous)
        if let thumbnail = attachment.thumbnail {
            Image(uiImage: thumbnail).resizable().scaledToFill()
                .frame(width: Metrics.attachTile, height: Metrics.attachTile)
                .clipShape(shape)
                .accessibilityLabel(attachment.name)
        } else {
            HStack(spacing: Metrics.Spacing.s) {
                Glyph(.doc, size: 22).foregroundStyle(Palette.muted)
                VStack(alignment: .leading, spacing: 2) {
                    Text(attachment.name).font(.bodyStrong).lineLimit(1).truncationMode(.middle)
                    Text(attachment.size).font(.meta).foregroundStyle(Palette.muted)
                }
            }
            .padding(.horizontal, Metrics.Spacing.m)
            .frame(maxWidth: 200, minHeight: Metrics.attachTile, maxHeight: Metrics.attachTile, alignment: .leading)
            .background(Palette.tint, in: shape)
            .accessibilityElement(children: .combine)
        }
    }

    private func remove(_ attachment: AskAttachment) -> some View {
        Button {
            withAnimation(Motion.standard) { attachments.removeAll { $0.id == attachment.id } }
        } label: {
            Glyph(.close, size: 10).foregroundStyle(Palette.bg)
                .frame(width: Metrics.attachRemove, height: Metrics.attachRemove)
                .background(Palette.fg, in: .circle)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget, alignment: .topTrailing)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .offset(x: Metrics.Spacing.xs, y: -Metrics.Spacing.xs)
        .accessibilityLabel("Remove \(attachment.name)")
    }
}
