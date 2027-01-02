import LifeWire
import SwiftUI
import UIKit

extension DraftView {
    var mailTranslation: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(PhoneCopy.translation)
                .font(.metaStrong)
                .foregroundStyle(Palette.muted)
            // One paragraph per bubble, as they go.
            Text(translations.joined(separator: "\n\n"))
                .font(.body15)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Metrics.Spacing.m)
        .background(Palette.paper, in: .rect(cornerRadius: Metrics.Radius.control))
        .padding(.top, Metrics.Spacing.s)
    }

    func indexedFiles(_ slice: ArraySlice<RequestForOwner.Draft.File>)
        -> [(index: Int, file: RequestForOwner.Draft.File)]
    {
        zip(slice.indices, slice).map { (index: $0, file: $1) }
    }

    var draftPhotos: RequestMediaGallery {
        RequestMediaGallery.draftPhotos(card: card, files: draft.files)
    }

    var hasDraftPhotoGallery: Bool { !draftPhotos.isEmpty }

    var otherDraftFiles: [(index: Int, file: RequestForOwner.Draft.File)] {
        (draft.files ?? []).enumerated().compactMap { index, file in
            file.isPhoto ? nil : (index: index, file: file)
        }
    }

    var draftPhotoGallery: some View {
        RequestMediaGalleryView(
            gallery: draftPhotos,
            thumbnails: thumbnails,
            namespace: opening?.namespace,
            zoomPrefix: "\(zoomScopeID)/gallery",
            onOpen: opening.map { opening in
                { items, initialIndex, zoomID in
                    let photoItems = items.compactMap { item -> DraftPhotoItem? in
                        guard case .draftFile(_, let originalIndex) = item.source else { return nil }
                        return DraftPhotoItem(index: originalIndex, name: item.name)
                    }
                    guard !photoItems.isEmpty else { return }
                    if let openPhotos = opening.openPhotos {
                        openPhotos(card, photoItems, initialIndex, zoomID)
                    } else if photoItems.indices.contains(initialIndex) {
                        let picked = photoItems[initialIndex]
                        opening.open(card, picked.index, picked.name, zoomID)
                    }
                }
            }
        )
    }

    /// A file of the draft: a photo or a video as its thumbnail (`GET /files/<card>/<n>`), anything else its chip.
    @ViewBuilder func draftFile(_ index: Int, _ file: RequestForOwner.Draft.File) -> some View {
        if file.isPhoto || file.isVideo, !card.isEmpty {
            DraftThumb(
                source: .draftFile(card: card, index: index), name: file.name, isVideo: file.isVideo,
                loader: thumbnails)
        } else {
            fileRow(file.name, size: file.size, glyph: file.glyph)
        }
    }

    @ViewBuilder func receivedFile(_ file: RequestForOwner.Draft.Recent.File) -> some View {
        let shown: AnyView =
            if let token = file.token, file.kind == .photo || file.kind == .video {
                AnyView(
                    DraftThumb(
                        source: .chatFile(token: token), name: file.name, isVideo: file.kind == .video,
                        loader: thumbnails))
            } else {
                AnyView(fileRow(file.name, size: file.size, glyph: file.kind.glyph))
            }
        if let token = file.token, let opening, let open = opening.openChat {
            let id = "\(zoomScopeID)/\(token)"
            Button {
                open(token, file.name, id)
            } label: {
                shown
            }.buttonStyle(.plain).matchedTransitionSource(id: id, in: opening.namespace)
        } else {
            shown
        }
    }

    /// A file of the draft: where the app draws it, a tap opens it full page, growing from it.
    @ViewBuilder func opens(
        _ index: Int, _ file: RequestForOwner.Draft.File, @ViewBuilder _ content: () -> some View
    ) -> some View {
        if let opening, !card.isEmpty {
            let id = "\(zoomScopeID)/file\(index)"
            Button {
                if file.isPhoto, let openPhotos = opening.openPhotos {
                    let photos = (draft.files ?? []).enumerated().compactMap { offset, candidate -> DraftPhotoItem? in
                        candidate.isPhoto ? DraftPhotoItem(index: offset, name: candidate.name) : nil
                    }
                    if photos.count > 1, let initialIndex = photos.firstIndex(where: { $0.index == index }) {
                        openPhotos(card, photos, initialIndex, id)
                        return
                    }
                }
                opening.open(card, index, file.name, id)
            } label: {
                content()
            }
            .buttonStyle(.plain).accessibilityHint("Opens it")
            .matchedTransitionSource(id: id, in: opening.namespace)
        } else {
            content()
        }
    }

    // MARK: Mail

    @ViewBuilder var mail: some View {
        let sheet = draft.mailSheet(isRecipientGuessed: isGuessed)
        if showsRecent, let thread = sheet?.thread {
            let who = Text(thread.sender).foregroundStyle(Palette.fg).bold()
            let when =
                thread.at.map {
                    " · "
                        + $0.formatted(
                            Date.FormatStyle(timeZone: calendar.atZone(thread.timeZone).timeZone).day().month(
                                .abbreviated))
                } ?? ""
            Text("\(who)\(when) · \(thread.text)").font(.line).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .anchorPreference(key: DraftContextEnd.self, value: .bottom) { $0 }
            if isNoteOverBubbles, let shownNote {
                // Under the mail it answers, right over his outgoing sheet: it names his mail, never theirs.
                Text(shownNote).font(.line).foregroundStyle(Palette.muted).padding(.top, Metrics.Spacing.s)
            }
        }
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(sheet?.fields ?? [], id: \.label) { field in
                mailFieldRow(field)
            }
            if !draft.bubbleWords.isEmpty {
                copyable(
                    words.font(.body15).padding(.top, Metrics.Spacing.optical).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading),
                    draft.bubbleWords.first, beside: .trailing)
            }
            if hasDraftPhotoGallery {
                draftPhotoGallery
                ForEach(otherDraftFiles, id: \.index) { entry in
                    opens(entry.index, entry.file) {
                        if entry.file.isVideo, !card.isEmpty {
                            draftFile(entry.index, entry.file)
                        } else {
                            mailFileChip(entry.file)
                        }
                    }
                }
            } else {
                ForEach(Array((draft.files ?? []).enumerated()), id: \.offset) { index, file in
                    opens(index, file) {
                        if file.isPhoto || file.isVideo, !card.isEmpty {
                            draftFile(index, file)
                        } else {
                            mailFileChip(file)
                        }
                    }
                }
            }
        }
        .beingRewritten(isRedrafting)
        .foregroundStyle(Palette.fg).padding(Metrics.Spacing.content).frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.glass, in: .rect(cornerRadius: Metrics.Radius.control))
        .overlay {
            if isDrafted {
                // The same dashes as a chat's draft: Life's own look takes `fg`, softened.
                RoundedRectangle(cornerRadius: Metrics.Radius.control).strokeBorder(
                    look.accent.opacity(Metrics.Opacity.earlier), style: ChatLook.dashed)
            }
        }
    }

    // MARK: Parts

    func mailFileChip(_ file: RequestForOwner.Draft.File) -> some View {
        Label(
            "\(file.name) · \(file.size.formatted(.byteCount(style: .file)))",
            systemImage: file.glyph
        )
        .font(.line)
        .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
        .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.control))
    }

    func fileRow(_ name: String, size: Int?, glyph: String) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            Image(systemName: glyph).frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                .background(look.quoteTint, in: .rect(cornerRadius: Metrics.Radius.control))
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                Text(name).fontWeight(.semibold)
                if let size {
                    Text(size.formatted(.byteCount(style: .file))).font(.line).opacity(
                        Metrics.Opacity.faded + Metrics.Opacity.earlier)
                }
            }
        }
    }

    @ViewBuilder private func mailFieldRow(_ field: RequestForOwner.MailSheet.Field) -> some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: Metrics.Spacing.hairlineGap) {
                Text(field.label).foregroundStyle(Palette.muted)
                Text(field.value).fontWeight(field.isBold ? .semibold : nil)
            }
            .font(.line)
        } else {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m) {
                Text(field.label)
                    .foregroundStyle(Palette.muted)
                    .frame(minWidth: Metrics.Chat.rowFace, alignment: .leading)
                    .fixedSize(horizontal: true, vertical: false)
                Text(field.value).fontWeight(field.isBold ? .semibold : nil)
            }
            .font(.line)
        }
    }
}

extension DraftView.Recipient {
    /// A card's recipient: the chat as its head names it, the face of whoever Life holds the chat to be.
    public static func of(_ requestForOwner: RequestForOwner) -> Self {
        let draft = requestForOwner.draft
        let network = requestForOwner.head?.network ?? NetworkName.name(draft?.channel)
        let name =
            requestForOwner.isRecipientGuessed
            ? requestForOwner.networkIdentity?.shownName ?? draft?.to ?? ""
            : requestForOwner.head?.name ?? draft?.to ?? ""
        return Self(
            name: name, network: network,
            party: requestForOwner.draftParty,
            openUrl: requestForOwner.networkIdentity?.openUrl)
    }
}

extension FileKind {
    /// Its glyph in a chat's file bubble.
    fileprivate var glyph: String {
        switch self {
        case .photo: "photo"
        case .video: "video"
        case .audio: "waveform"
        case .pdf, .document, .unknown: "doc"
        }
    }
}

extension RequestForOwner.Draft.File {
    fileprivate var glyph: String { isPhoto ? "photo" : isVideo ? "video" : "doc" }
    fileprivate var isVideo: Bool { mime?.hasPrefix("video/") ?? false }
}
