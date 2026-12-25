import LifeTransport
import LifeWire
import LifeUI
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct AttachmentTray: View {
    @Binding var attachments: [AskAttachment]
    @Environment(LifeStore.self) private var life

    var body: some View {
        ScrollView(.horizontal) {
            HStack(spacing: Metrics.Spacing.s) {
                ForEach(attachments) { attachment in
                    AttachmentTile(attachment: attachment) { life.uploads.retry(attachment.upload) }
                        .overlay(alignment: .topTrailing) { remove(attachment) }
                        .transition(.scale(scale: 0.6).combined(with: .opacity))
                }
            }
            .padding(.top, Metrics.Spacing.m).padding(.horizontal, Metrics.Spacing.m)
        }
        .scrollIndicators(.hidden)
        .scrollClipDisabled()
        // Explicit finite height so animated insertion inside `.safeAreaBar(edge: .bottom)` never lets the horizontal
        // `ScrollView` expand or collapse the composer bar.
        .frame(height: Metrics.attachTile + Metrics.Spacing.m)
    }

    private func remove(_ attachment: AskAttachment) -> some View {
        Button {
            life.uploads.remove(attachment.upload)
            Motion.animate(Motion.keyboard) { attachments.removeAll { $0.id == attachment.id } }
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

/// One attachment's tile. A view of its own: it alone reads how far its upload is, so the composer never redraws with it.
private struct AttachmentTile: View {
    let attachment: AskAttachment
    let retry: () -> Void

    var body: some View { picture.overlay { state } }

    private var percent: String { attachment.upload.share.formatted(.percent.precision(.fractionLength(0))) }

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: Metrics.Radius.block, style: .continuous)
    }

    @ViewBuilder private var picture: some View {
        Group {
            if let thumbnail = attachment.thumbnail {
                Image(uiImage: thumbnail).resizable().scaledToFill()
                    .frame(width: Metrics.attachTile, height: Metrics.attachTile)
            } else {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    // How its upload goes, in its mark's place: over the tile it would cover the name.
                    if attachment.isUploading || attachment.failure != nil {
                        mark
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
        .accessibilityValue(attachment.failure ?? (attachment.isUploading ? "Uploading, \(percent)" : ""))
    }

    @ViewBuilder private var mark: some View {
        if attachment.isUploading {
            UploadRing(share: attachment.upload.share)
        } else if attachment.failure != nil {
            Glyph(.undo, size: 18).foregroundStyle(Palette.fg)
        }
    }

    @ViewBuilder private var state: some View {
        if attachment.thumbnail != nil { mark }
        if let failure = attachment.failure {
            Button {
                retry()
            } label: {
                Color.clear.contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Try again: \(failure)")
        }
    }
}

/// How much of an upload went, as the spinner's ring filling: its size, its 2 pt line and its track.
private struct UploadRing: View {
    let share: Double

    var body: some View {
        ZStack {
            Circle().stroke(Palette.tint, lineWidth: 2)
            Circle().trim(from: 0, to: share).stroke(Palette.fg, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                .rotationEffect(.degrees(-90))
                .animation(.linear(duration: 0.1), value: share)
        }
        .padding(Metrics.Spacing.hairlineGap)
        .frame(width: Spinner.Size.regular.rawValue, height: Spinner.Size.regular.rawValue)
        .accessibilityHidden(true)
    }
}
