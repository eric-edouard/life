import Foundation

/// The Ask pages mounted now (`id` = `AskPresentation.id`), each with what the field may target on it: its resolved ref
/// once known, whether it is a card, whether it settled. Registering on appear and removing on disappear guarantees a
/// late read from a dismissed page can never re-open it; the order of pages is the door's.
struct OpenedCards {
    struct Page {
        var ref: String?
        var isCard: Bool
        var isSettled = false
    }

    private var pages: [UUID: Page] = [:]

    subscript(id: UUID) -> Page? { pages[id] }

    /// All currently registered Ask presentation ids.
    var ids: [UUID] { Array(pages.keys) }

    /// The refs of the mounted card pages: the pushed cards a read must not drop while they show.
    var cardRefs: [String] { pages.values.filter(\.isCard).compactMap(\.ref) }

    mutating func register(_ id: UUID, isCard: Bool) {
        if pages[id] == nil { pages[id] = Page(ref: nil, isCard: isCard) }
    }

    /// Takes `change` on the still-mounted page `id` (ignored once dismissed); returns the ref it held before.
    mutating func change(_ id: UUID, _ change: CardViewResolution.OpenedAskChange) -> String? {
        guard var page = pages[id] else { return nil }
        let before = page.ref
        switch change {
        case .open(let ref): (page.ref, page.isSettled) = (ref, false)
        case .evidence(let ref): (page.ref, page.isCard, page.isSettled) = (ref, false, false)
        case .clear, .unresolve: (page.ref, page.isSettled) = (nil, change == .clear)
        }
        pages[id] = page
        return before
    }

    mutating func remove(_ id: UUID) { pages[id] = nil }
}
