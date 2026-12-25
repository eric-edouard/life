import Foundation

/// One image shown in an owner request's cover or three-column gallery.
public struct RequestMediaItem: Identifiable, Equatable, Sendable {
    public enum Source: Hashable, Sendable {
        /// A photo in `request.draft.files`, preserving its original index for `GET /files/<card>/<index>`.
        case draftFile(card: String, index: Int)
        /// A kept picture (`life:file:file_<64 hex>`) linked in `request.context` / `request.lifeLinks` (`GET /files/<id>`).
        case requestFile(card: String, id: String)
        /// A bound review/proof file (image or PDF) on `request.reviewFiles` (`GET /files/<card>/review/<index>`).
        case reviewFile(card: String, index: Int, sha256: String, mime: String)

        public var stableID: String {
            switch self {
            case .draftFile(let card, let index): "card:\(card)/\(index)"
            case .requestFile(let card, let id): "request-file:\(card)/\(id)"
            case .reviewFile(let card, let index, let sha256, _): "review:\(card)/\(index)/\(sha256)"
            }
        }

        /// A linked picture or review proof must recheck availability/integrity on open rather than serving a shared cache.
        public var thumbnailCacheKey: String? {
            switch self {
            case .draftFile(let card, let index): "\(card)/\(index)"
            case .requestFile, .reviewFile: nil
            }
        }
    }

    public let id: String
    public let name: String
    public let source: Source
    public let label: String?
    public let isChanged: Bool
    public let optionId: String?
    public let isAvailable: Bool
    public let mime: String?
    public let size: Int?
    public let fileID: String?

    public var isPhoto: Bool { mime?.hasPrefix("image/") ?? true }
    public var isPDF: Bool { mime == "application/pdf" }

    public init(
        id: String? = nil, name: String, source: Source, label: String? = nil, isChanged: Bool = false,
        optionId: String? = nil, isAvailable: Bool = true, mime: String? = nil, size: Int? = nil,
        fileID: String? = nil
    ) {
        self.id = id ?? source.stableID
        self.name = name
        self.source = source
        self.label = label
        self.isChanged = isChanged
        self.optionId = optionId
        self.isAvailable = isAvailable
        self.mime = mime
        self.size = size
        self.fileID = fileID
    }
}

/// Thumbnail load state for a request media tile.
public enum RequestMediaLoadState: Equatable, Sendable {
    case loading
    case loaded
    case failed
}

/// Pure layout and pager-selection model for owner-request images:
/// 0 -> empty, 1 -> single cover, 2+ -> three-column gallery capped at 12 thumbnails with overflow count
/// while keeping every item (including 13+) accessible in the full-screen `FilePresentation` pager.
public struct RequestMediaGallery: Equatable, Sendable {
    public static let maxVisibleThumbnails = 12
    public static let columnCount = 3

    public enum Presentation: Equatable, Sendable {
        case empty
        case cover(RequestMediaItem)
        case grid(visible: [RequestMediaItem], overflowCount: Int)
    }

    public let items: [RequestMediaItem]

    public init(items: [RequestMediaItem]) {
        self.items = items
    }

    public var isEmpty: Bool { items.isEmpty }

    public var presentation: Presentation {
        switch items.count {
        case 0:
            .empty
        case 1:
            .cover(items[0])
        default:
            .grid(
                visible: Array(items.prefix(Self.maxVisibleThumbnails)),
                overflowCount: max(0, items.count - Self.maxVisibleThumbnails)
            )
        }
    }

    /// Extracts photo attachments from `draft.files`, preserving each photo's original index in `draft.files`.
    public static func draftPhotos(card: String, files: [RequestForOwner.Draft.File]?) -> Self {
        guard !card.isEmpty, let files else { return Self(items: []) }
        let items = files.enumerated().compactMap { offset, file -> RequestMediaItem? in
            guard file.isPhoto else { return nil }
            let name = file.name.trimmingCharacters(in: .whitespacesAndNewlines)
            return RequestMediaItem(
                name: name.isEmpty ? "Photo" : name,
                source: .draftFile(card: card, index: offset)
            )
        }
        return Self(items: items)
    }

    /// Extracts deduplicated kept-picture references (`life:file:file_<64 hex>`) from `request.lifeLinks` in order.
    public static func contextPictures(card: String, lifeLinks: [RequestForOwner.LifeLink]?) -> Self {
        guard !card.isEmpty, let lifeLinks else { return Self(items: []) }
        var seen = Set<String>()
        var items: [RequestMediaItem] = []
        for link in lifeLinks where link.kind == .file {
            guard let file = ThreadFile.madePicture(link.ref), seen.insert(file.id).inserted else { continue }
            items.append(
                RequestMediaItem(
                    name: "Photo",
                    source: .requestFile(card: card, id: file.id)
                )
            )
        }
        return Self(items: items)
    }

    /// All bound review files (images and PDFs) ordered with changed files first while preserving each file's server index.
    public static func reviewFiles(card: String, files: [RequestForOwner.ReviewFile]?) -> Self {
        guard !card.isEmpty, let files, !files.isEmpty else { return Self(items: []) }
        let ordered = files.filter(\.isChanged) + files.filter { !$0.isChanged }
        let items = ordered.map { file in
            let name = file.name.trimmingCharacters(in: .whitespacesAndNewlines)
            return RequestMediaItem(
                name: name.isEmpty ? (file.isPDF ? "Document.pdf" : "Photo") : name,
                source: .reviewFile(card: card, index: file.index, sha256: file.sha256, mime: file.mime),
                label: file.label,
                isChanged: file.isChanged,
                optionId: file.optionId,
                isAvailable: file.isAvailable,
                mime: file.mime,
                size: file.size,
                fileID: file.id
            )
        }
        return Self(items: items)
    }

    /// Image-only subset of `reviewFiles` in the same changed-first order for the visual gallery.
    public static func reviewPhotos(card: String, files: [RequestForOwner.ReviewFile]?) -> Self {
        Self(items: reviewFiles(card: card, files: files).items.filter(\.isPhoto))
    }

    /// Non-image (e.g. PDF) subset of `reviewFiles` in the same changed-first order for document rows.
    public static func reviewDocuments(card: String, files: [RequestForOwner.ReviewFile]?) -> [RequestMediaItem] {
        reviewFiles(card: card, files: files).items.filter { !$0.isPhoto }
    }

    /// Returns the full item list (including overflow beyond 12) and clamped initial index for `FilePresentation`.
    public func pagerSelection(tappingVisibleIndex index: Int) -> (items: [RequestMediaItem], initialIndex: Int)? {
        guard !items.isEmpty else { return nil }
        let clamped = min(max(index, 0), items.count - 1)
        return (items: items, initialIndex: clamped)
    }

    /// Formatted overflow badge (`"+1"`, `"+4"`) for the 12th tile when more than 12 photos exist.
    public static func overflowBadge(for overflowCount: Int) -> String? {
        overflowCount > 0 ? "+\(overflowCount)" : nil
    }

    /// VoiceOver label for a cover or grid tile, announcing load state, position and overflow count.
    public static func tileAccessibilityLabel(
        item: RequestMediaItem,
        index: Int,
        total: Int,
        overflowCount: Int,
        isOverflowTile: Bool,
        state: RequestMediaLoadState
    ) -> String {
        var parts: [String] = []
        switch state {
        case .failed:
            parts.append("Couldn’t load \(item.name)")
        case .loading:
            parts.append("\(item.name), loading")
        case .loaded:
            parts.append(item.name)
        }
        if item.isChanged {
            parts.append("updated")
        }
        if let label = item.label, !label.isEmpty {
            parts.append(label)
        }
        if total > 1 {
            parts.append("photo \(index + 1) of \(total)")
        }
        if isOverflowTile, overflowCount > 0 {
            parts.append("plus \(overflowCount) more")
        }
        return parts.joined(separator: ", ")
    }
}
