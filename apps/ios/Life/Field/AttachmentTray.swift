import LifeWire
import LifeUI
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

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
                    // How its upload goes, in its mark's place: over the tile it would cover the name.
                    if attachment.isUploading || attachment.failure != nil {
                        mark(attachment)
                    } else {
                        Glyph(.doc, size: 20).foregroundStyle(Palette.muted)
                    }
                    Spacer(minLength: 0)
                    Text(attachment.name).font(.bodyStrong).lineLimit(2).truncationMode(.middle)
                    Text(attachment.size).font(.meta).foregroundStyle(Palette.muted)
                }
                .padding(Metrics.Spacing.m)
                .frame(width: Metrics.attachTile * 1.6, height: Metrics.attachTile, alignment: .leading)
                .background(Palette.tint)
            }
        }
        // A veil, never a see-through picture: the composer's glass would show the thread behind it.
        .overlay {
            if attachment.thumbnail != nil, attachment.isUploading || attachment.failure != nil {
                Palette.bg.opacity(Metrics.Opacity.dim)
            }
        }
        .clipShape(shape)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(attachment.name)
        .accessibilityValue(attachment.failure ?? (attachment.isUploading ? "Uploading" : ""))
    }

    @ViewBuilder private func mark(_ attachment: AskAttachment) -> some View {
        if attachment.isUploading {
            Spinner().foregroundStyle(Palette.fg)
        } else if attachment.failure != nil {
            Glyph(.undo, size: 18).foregroundStyle(Palette.fg)
        }
    }

    @ViewBuilder private func state(_ attachment: AskAttachment) -> some View {
        if attachment.thumbnail != nil { mark(attachment) }
        if let failure = attachment.failure {
            Button {
                retry(attachment.id)
            } label: {
                Color.clear.contentShape(.rect)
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
                .background(Palette.bg, in: .circle)
                .padding(Metrics.Spacing.xs)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget, alignment: .topTrailing)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Remove \(attachment.name)")
    }
}
