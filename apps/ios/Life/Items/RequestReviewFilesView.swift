import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// Displays bound review/proof files (images and PDFs) beside an owner request, leading with changed items,
/// labeling changed sides/pages/variants, opening `FilePage` at the exact tapped index, and offering retry/correction
/// when any required proof fails to load.
struct RequestReviewFilesView: View {
    let card: RequestForOwner
    let allReview: RequestMediaGallery
    let mediaZoomScope: UUID
    @Binding var failedReviewFileIDs: Set<String>
    @Binding var reviewReloadAttempt: Int

    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.draftFileOpening) private var draftFileOpening

    private var photos: RequestMediaGallery {
        RequestMediaGallery(items: allReview.items.filter(\.isPhoto))
    }

    private var documents: [RequestMediaItem] {
        allReview.items.filter { !$0.isPhoto }
    }

    private var optionLabels: [String: String] {
        Dictionary(uniqueKeysWithValues: card.options.map { ($0.id, $0.label) })
    }

    private var unavailable: [RequestMediaItem] {
        allReview.items.filter { item in
            !item.isAvailable || item.fileID.map { failedReviewFileIDs.contains($0) } == true
        }
    }

    var body: some View {
        let reloadToken = "\(life.isOutOfReach ? "offline" : "online"):\(reviewReloadAttempt)"
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if !photos.isEmpty {
                RequestMediaGalleryView(
                    gallery: photos,
                    thumbnails: life.draftThumbnails,
                    reloadToken: reloadToken,
                    namespace: draftFileOpening?.namespace,
                    zoomPrefix: "\(mediaZoomScope)/\(card.ref)",
                    onOpen: { items, initialIndex, zoomID in
                        guard items.indices.contains(initialIndex) else { return }
                        openReviewFile(tapped: items[initialIndex], zoomID: zoomID)
                    },
                    onLoadStateChange: { item, state in
                        guard let id = item.fileID else { return }
                        if state == .failed {
                            failedReviewFileIDs.insert(id)
                        } else if state == .loaded {
                            failedReviewFileIDs.remove(id)
                        }
                    }
                )
                let captioned = photos.items.filter { $0.optionId != nil || $0.label != nil || $0.isChanged }
                if !captioned.isEmpty {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        ForEach(captioned) { item in
                            reviewMetaLine(item: item)
                        }
                    }
                }
            }
            if !documents.isEmpty {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    ForEach(documents) { item in
                        documentRow(item: item)
                    }
                }
            }
            if !unavailable.isEmpty {
                recoveryRow
            }
        }
        .onChange(of: card.cardVersion) { _, _ in
            failedReviewFileIDs.removeAll()
        }
    }

    @ViewBuilder private func documentRow(item: RequestMediaItem) -> some View {
        let zoomID = "\(mediaZoomScope)/\(card.ref)/\(item.id)"
        Button {
            openReviewFile(tapped: item, zoomID: zoomID)
        } label: {
            HStack(spacing: Metrics.Spacing.s) {
                Glyph(.doc, size: Metrics.Attachment.fileGlyph)
                    .foregroundStyle(item.isAvailable ? Palette.ai : Palette.flag)
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(item.name)
                        .font(.bodyBold)
                        .foregroundStyle(Palette.fg)
                        .multilineTextAlignment(.leading)
                    reviewMetaLine(item: item)
                }
                Spacer(minLength: Metrics.Spacing.xs)
                Glyph(.open, size: Metrics.Chat.badge)
                    .foregroundStyle(Palette.muted)
            }
            .padding(.horizontal, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.s)
            .frame(maxWidth: .infinity, alignment: .leading)
            .cardGlass()
        }
        .buttonStyle(.plain)
        .disabled(!item.isAvailable)
        .pageZoomSource(zoomID)
        .accessibilityHint("Opens document")
    }

    private var recoveryRow: some View {
        HStack(spacing: Metrics.Spacing.s) {
            Text(
                "Couldn’t load \(unavailable.map(\.name).joined(separator: ", ")). Retry or ask for a revised file below."
            )
            .font(.meta)
            .foregroundStyle(Palette.flag)
            .fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(PhoneCopy.tryAgain) {
                failedReviewFileIDs.removeAll()
                reviewReloadAttempt += 1
                Task { await life.refreshItems() }
            }
            .buttonStyle(.pill(.quiet, size: .compact))
            .fixedSize()
        }
    }

    @ViewBuilder private func reviewMetaLine(item: RequestMediaItem) -> some View {
        let optionText: String? = item.optionId.flatMap { id -> String? in
            let label = (optionLabels[id] ?? id).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !label.isEmpty else { return nil }
            if let itemLabel = item.label?.trimmingCharacters(in: .whitespacesAndNewlines),
                itemLabel.caseInsensitiveCompare(label) == .orderedSame
            {
                return nil
            }
            return "“\(label)”"
        }
        let parts = [
            item.isChanged ? "Updated" : nil,
            item.label,
            optionText,
            !item.isAvailable ? "Unavailable" : nil,
        ].compactMap { value -> String? in
            guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
                return nil
            }
            return trimmed
        }
        if !parts.isEmpty {
            Text(parts.joined(separator: " · "))
                .font(.meta)
                .foregroundStyle(item.isAvailable ? Palette.muted : Palette.flag)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func openReviewFile(tapped: RequestMediaItem, zoomID: String) {
        let fileItems = allReview.items.compactMap { item -> FileItem? in
            guard case .reviewFile(let requestCard, let index, let sha256, _) = item.source else { return nil }
            return FileItem(
                name: item.name,
                source: .reviewFile(card: requestCard, index: index, sha256: sha256),
                preview: nil
            )
        }
        guard !fileItems.isEmpty else { return }
        let initialIndex = allReview.items.firstIndex(where: { $0.id == tapped.id }) ?? 0
        door?.open(
            .file(FilePresentation(items: fileItems, initialIndex: initialIndex)),
            zoom: .from(zoomID))
    }
}
