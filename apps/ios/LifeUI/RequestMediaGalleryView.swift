import LifeWire
import SwiftUI
import UIKit

/// Owner-request image presentation: one photo as a cover, two or more as a three-column square gallery
/// capped at 12 thumbnails with an accessible `+N` overflow badge on tile 12. Tapping any tile opens the full
/// `FilePresentation` pager across all items (including overflow) at the tapped index.
public struct RequestMediaGalleryView: View {
    public let gallery: RequestMediaGallery
    public var thumbnails: DraftThumbnails?
    /// Changes when connectivity returns so failed thumbnails retry automatically.
    public var reloadToken = ""
    public var namespace: Namespace.ID?
    public var zoomPrefix: String
    public var onOpen: (([RequestMediaItem], Int, String) -> Void)?

    public init(
        gallery: RequestMediaGallery,
        thumbnails: DraftThumbnails? = nil,
        reloadToken: String = "",
        namespace: Namespace.ID? = nil,
        zoomPrefix: String = "request-media",
        onOpen: (([RequestMediaItem], Int, String) -> Void)? = nil
    ) {
        self.gallery = gallery
        self.thumbnails = thumbnails
        self.reloadToken = reloadToken
        self.namespace = namespace
        self.zoomPrefix = zoomPrefix
        self.onOpen = onOpen
    }

    private var columns: [GridItem] {
        Array(
            repeating: GridItem(.flexible(), spacing: Metrics.Spacing.xs),
            count: RequestMediaGallery.columnCount
        )
    }

    public var body: some View {
        switch gallery.presentation {
        case .empty:
            EmptyView()
        case .cover(let item):
            tileButton(
                item: item,
                index: 0,
                total: 1,
                overflowCount: 0,
                isOverflowTile: false,
                isCover: true
            )
        case .grid(let visible, let overflowCount):
            LazyVGrid(columns: columns, spacing: Metrics.Spacing.xs) {
                ForEach(Array(visible.enumerated()), id: \.element.id) { index, item in
                    tileButton(
                        item: item,
                        index: index,
                        total: gallery.items.count,
                        overflowCount: overflowCount,
                        isOverflowTile: index == visible.count - 1 && overflowCount > 0,
                        isCover: false
                    )
                }
            }
        }
    }

    @ViewBuilder private func tileButton(
        item: RequestMediaItem,
        index: Int,
        total: Int,
        overflowCount: Int,
        isOverflowTile: Bool,
        isCover: Bool
    ) -> some View {
        let zoomID = "\(zoomPrefix)/\(item.id)"
        let tile = RequestMediaTile(
            item: item,
            index: index,
            total: total,
            overflowCount: overflowCount,
            isOverflowTile: isOverflowTile,
            isCover: isCover,
            thumbnails: thumbnails,
            reloadToken: reloadToken
        )
        if let onOpen {
            let button = Button {
                guard let selection = gallery.pagerSelection(tappingVisibleIndex: index) else { return }
                onOpen(selection.items, selection.initialIndex, zoomID)
            } label: {
                tile
            }
            .buttonStyle(.plain)
            .accessibilityHint("Opens photo")
            if let namespace {
                button.matchedTransitionSource(id: zoomID, in: namespace)
            } else {
                button
            }
        } else {
            tile
        }
    }
}

private struct RequestMediaTile: View {
    let item: RequestMediaItem
    let index: Int
    let total: Int
    let overflowCount: Int
    let isOverflowTile: Bool
    let isCover: Bool
    let thumbnails: DraftThumbnails?
    let reloadToken: String

    @State private var loaded: (key: String, image: UIImage)?
    @State private var failedKey: String?

    private var key: String { item.source.stableID }

    private var image: UIImage? {
        loaded.flatMap { $0.key == key ? $0.image : nil }
            ?? item.source.thumbnailCacheKey.flatMap { Thumbnails.image($0) }
    }

    private var loadState: RequestMediaLoadState {
        if image != nil { return .loaded }
        if failedKey == key { return .failed }
        return .loading
    }

    private var thumbnailSource: DraftThumbnails.Source {
        switch item.source {
        case .draftFile(let card, let index): .draftFile(card: card, index: index)
        case .requestFile(_, let id): .requestFile(id: id)
        }
    }

    var body: some View {
        let shownImage = image
        let radius = isCover ? Metrics.Radius.block : Metrics.Radius.control
        Palette.tint
            .aspectRatio(isCover ? Metrics.RequestMedia.coverAspectRatio : 1, contentMode: .fit)
            .frame(maxWidth: .infinity, maxHeight: isCover ? Metrics.RequestMedia.coverMaxHeight : nil)
            .overlay {
                if let shownImage {
                    Image(uiImage: shownImage)
                        .resizable()
                        .scaledToFill()
                        .accessibilityHidden(true)
                        .transition(Motion.fade)
                } else if loadState == .failed {
                    VStack(spacing: Metrics.Spacing.xs) {
                        Glyph(.photo, size: isCover ? Metrics.Attachment.fileGlyph : Metrics.Chat.badge)
                        if isCover {
                            Text("Couldn’t load photo")
                                .font(.meta)
                        }
                    }
                    .foregroundStyle(Palette.muted)
                    .padding(Metrics.Spacing.xs)
                    .transition(Motion.fade)
                } else {
                    Glyph(.photo, size: isCover ? Metrics.Attachment.fileGlyph : Metrics.Chat.badge)
                        .foregroundStyle(Palette.muted)
                        .opacity(Metrics.Opacity.dim)
                }
            }
            .overlay {
                if isOverflowTile, let badge = RequestMediaGallery.overflowBadge(for: overflowCount) {
                    ZStack {
                        Palette.onLightBubble.opacity(Metrics.Opacity.dim)
                        Text(badge)
                            .font(.bodyBold)
                            .monospacedDigit()
                            .foregroundStyle(Palette.onDarkBubble)
                    }
                    .accessibilityHidden(true)
                }
            }
            .clipShape(.rect(cornerRadius: radius, style: .continuous))
            .contentShape(.rect)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(
                RequestMediaGallery.tileAccessibilityLabel(
                    item: item,
                    index: index,
                    total: total,
                    overflowCount: overflowCount,
                    isOverflowTile: isOverflowTile,
                    state: loadState
                )
            )
            .task(id: "\(key):\(reloadToken)") {
                await loadThumbnail()
            }
    }

    private func loadThumbnail() async {
        guard image == nil, let thumbnails else { return }
        if failedKey == key {
            Motion.animate { failedKey = nil }
        }
        let decoded = await thumbnails.load(thumbnailSource)
        guard !Task.isCancelled else { return }
        if let decoded {
            if let cacheKey = item.source.thumbnailCacheKey { Thumbnails.keep(decoded, for: cacheKey) }
            Motion.animate { loaded = (key, decoded) }
        } else {
            Motion.animate { failedKey = key }
        }
    }
}
