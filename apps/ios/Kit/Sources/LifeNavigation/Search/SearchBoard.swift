import Foundation
import LifeWire
import Wire

/// What Search finds, in the order its headings stand when they are found together.
public enum SearchKind: String, CaseIterable, Codable, Sendable {
    case people, matters, projects, settings
    case askedLife = "asked-life"
    case screen, mail, notes, photos
    case saidAloud = "said-aloud"
}

/// One result: what its row says and the page it opens.
public struct SearchFind: Identifiable, Equatable, Sendable {
    public enum Opens: Codable, Hashable, Sendable {
        case matter(String), person(String), project(String), setting(String)
        /// Life's answer: its entry in the thread, or this phone's own id before Life numbered it.
        case turn(entry: Int?, local: UUID?)
        /// The evidence page, by its ref.
        case evidence(String)
    }

    /// One result a thing: a mail thread, a note, a turn, whichever read or phone found it.
    public let id: String
    public let kind: SearchKind
    public let title: String
    public let detail: String
    public let at: Date?
    public let opens: Opens
    /// Whose face a mail shows, when Life knows them, and the name when it doesn't.
    public let personRef: String?
    public let who: String?
    /// A matter that is over.
    public let isClosed: Bool

    public init(
        id: String, kind: SearchKind, title: String, detail: String = "", at: Date? = nil, opens: Opens,
        personRef: String? = nil, who: String? = nil, isClosed: Bool = false
    ) {
        (self.id, self.kind, self.title, self.detail, self.at) = (id, kind, title, detail, at)
        (self.opens, self.personRef, self.who, self.isClosed) = (opens, personRef, who, isClosed)
    }

    /// A hit of `search_phone`; nil: a kind this app doesn't know, or one with nothing to open.
    public init?(_ hit: PhoneSearchHit, tokens: [String]) {
        let kind: SearchKind
        let opens: Opens
        var id = hit.group ?? hit.id
        switch hit.kind {
        case .matter: (kind, opens) = (.matters, .matter(hit.id))
        case .project: (kind, opens) = (.projects, .project(String(hit.id.trimmingPrefix("project:"))))
        case .lifeTurn:
            guard let turn = hit.turnId else { return nil }
            (kind, opens, id) = (.askedLife, .turn(entry: turn, local: nil), Self.turnID(turn))
        case .mail: (kind, opens) = (.mail, .evidence(hit.id))
        case .note: (kind, opens) = (.notes, .evidence(hit.id))
        case .photo: (kind, opens) = (.photos, .evidence(hit.id))
        case .screen: (kind, opens) = (.screen, .evidence(hit.screenRef ?? hit.id))
        case .transcript:
            guard let conversation = hit.conversationId else { return nil }
            (kind, opens) = (.saidAloud, .evidence(conversation))
        case .unknown: return nil
        }
        self.init(
            id: id, kind: kind, title: hit.title.replacing(" · Pendant", with: ""),
            detail: GlobalSearch.excerpt(of: hit.snippet, tokens: tokens), at: Date(wire: hit.at), opens: opens,
            personRef: hit.personRef, who: hit.who, isClosed: hit.isClosed ?? false)
    }

    public static func turnID(_ entry: Int) -> String { "turn \(entry)" }

    func holds(_ tokens: [String]) -> Bool { GlobalSearch.matches("\(title) \(detail)", tokens: tokens) }

    /// Two stretches of one window within ten minutes are one look at it.
    private static let sameLook: TimeInterval = 10 * 60

    func isSameLook(as other: Self) -> Bool {
        guard title == other.title, let at, let other = other.at else { return false }
        return abs(at.timeIntervalSince(other)) <= Self.sameLook
    }
}

/// One read's answer, its rows made.
struct SearchFound: Sendable {
    let finds: [SearchFind]
    let notices: [String]
    let spelled: [String]
    /// What this phone holds of the words as spelled.
    var local: [SearchFind] = []

    init(_ reply: PhoneSearchReply, tokens: [String]) {
        let spelled = GlobalSearch.tokens(of: reply.spelled ?? "")
        finds = reply.hits.compactMap { SearchFind($0, tokens: tokens + spelled) }
        (notices, self.spelled) = (reply.notices ?? [], spelled)
    }
}

/// What Search shows for the words he typed, as each read answers. Nothing on screen ever moves for a late answer: a kind
/// found late goes under those shown, a later read only adds to its kind, and a kind with another under it keeps the rows
/// it draws. Only his typing lays the kinds out again.
public struct SearchBoard: Equatable, Sendable {
    /// Rows a kind draws under its heading.
    public static let rowsShown = 3
    public static let tiers: Set<PhoneSearchReply.Tier> = [.fast, .memory, .meaning, .deep]

    /// This phone's own read of everyone in his life: here, still being read, or without an answer.
    public enum Directory: Sendable { case here, awaited, missing }

    public struct Section: Identifiable, Equatable, Sendable {
        public let kind: SearchKind
        public fileprivate(set) var finds: [SearchFind]
        fileprivate var shown: Int

        public var id: SearchKind { kind }
        public var rows: ArraySlice<SearchFind> { finds.prefix(shown) }
        public var hasMore: Bool { finds.count > shown }

        fileprivate init(kind: SearchKind, finds: [SearchFind]) {
            (self.kind, self.finds, shown) = (kind, finds, min(finds.count, SearchBoard.rowsShown))
        }
    }

    public private(set) var words = ""
    public private(set) var tokens: [String] = []
    /// His words as Life's memory spells them, when it holds none typed so ("leese" is "lease").
    public private(set) var spelled: [String] = []
    /// Rows up from the last letter that hold only the words as they were spelled then: the next answer says if they stay.
    private var isCarrying = false
    /// Those rows: each gives way once its kind has one as he typed it.
    private var carried: Set<String> = []
    public private(set) var sections: [Section] = []
    /// The reads still to answer, and those that gave none.
    public private(set) var pending: Set<PhoneSearchReply.Tier> = []
    public private(set) var failed: Set<PhoneSearchReply.Tier> = []
    /// What Life says it could not look in.
    public private(set) var notices: [String] = []
    public private(set) var directory = Directory.here
    /// What this phone holds, kept back until the first read answers, so it lands in its place and moves nothing.
    private var held: [SearchFind] = []
    /// All this phone holds, for when the computer turns out to answer nothing.
    private var local: [SearchFind] = []
    /// What this phone holds of the words as spelled.
    private var meant: [SearchFind] = []

    public init() {}

    public var isSettled: Bool { pending.isEmpty && directory != .awaited }
    /// The computer answered nothing at all: what shows is this phone's alone.
    public var isPhoneOnly: Bool { failed == Self.tiers }
    /// Everything was looked in.
    public var isWhole: Bool { isSettled && failed.isEmpty && notices.isEmpty && directory == .here }
    public var finds: [SearchFind] { sections.flatMap(\.finds) }
    /// What a row draws in full ink.
    public var ink: [String] { tokens + spelled }

    /// New words: what still matches stays up, laid out afresh, with what this phone holds (`local`, whole). People and a
    /// kind already up show at once, the rest with the first answer.
    public mutating func ask(
        _ words: String, local: [SearchFind], isOutOfReach: Bool, directory: Directory = .here
    ) {
        let tokens = GlobalSearch.tokens(of: words)
        guard !tokens.isEmpty else {
            self = Self()
            self.words = words
            return
        }
        // One letter more or less of a misspelt word: its rows wait for the next answer, never blinking out under his typing.
        let isSameTry = !spelled.isEmpty && (words.hasPrefix(self.words) || self.words.hasPrefix(words))
        let spelled = isSameTry && !isOutOfReach ? spelled : []
        let localKinds: Set<SearchKind> = [.people, .settings]
        let typed = Set(local.map(\.kind))
        let kept = finds.filter {
            $0.holds(spelled) && !typed.contains($0.kind) || !localKinds.contains($0.kind) && $0.holds(tokens)
        }
        let up = Set(sections.map(\.kind)).union([.people])
        (self.words, self.tokens, self.spelled, sections) = (words, tokens, spelled, [])
        meant = []
        isCarrying = !spelled.isEmpty
        carried = Set(kept.filter { !$0.holds(tokens) }.map(\.id))
        (pending, failed, notices) = isOutOfReach ? ([], Self.tiers, []) : (Self.tiers, [], [])
        held = isOutOfReach ? [] : local.filter { !up.contains($0.kind) }
        (self.local, self.directory) = (local, directory == .awaited && isOutOfReach ? .missing : directory)
        add(local.filter { isOutOfReach || up.contains($0.kind) } + (isOutOfReach ? [] : kept))
    }

    /// `tier` answered, late or again: its results join, and what this phone kept back with the first.
    public mutating func receive(_ reply: PhoneSearchReply, for tier: PhoneSearchReply.Tier) {
        receive(SearchFound(reply, tokens: tokens), for: tier)
    }

    mutating func receive(_ answer: SearchFound, for tier: PhoneSearchReply.Tier) {
        guard pending.remove(tier) != nil || failed.remove(tier) != nil else { return }
        notices += answer.notices.filter { !notices.contains($0) }
        if isCarrying || !answer.spelled.isEmpty { spelled = answer.spelled }
        dropCarried(for: answer.finds)
        if !answer.local.isEmpty { meant = answer.local }
        add(answer.finds + meantNow(beside: answer.finds), with: tier == .fast)
    }

    public mutating func fail(_ tier: PhoneSearchReply.Tier) {
        guard pending.remove(tier) != nil else { return }
        failed.insert(tier)
        if isPhoneOnly {
            // What stayed up from his last words was the computer's: none of it is this phone's to show.
            (sections, held) = ([], [])
            add(local)
        } else if tier == .fast {
            add(meantNow(beside: []), with: true)
        }
    }

    /// Everyone in his life was read: `local` is what this phone holds now, `spelled` the same for his words as spelled.
    public mutating func receiveDirectory(_ local: [SearchFind], spelled: [SearchFind] = []) {
        guard !tokens.isEmpty else { return }
        (self.local, directory) = (local, .here)
        add((local + besideTyped(spelled)).filter { $0.kind == .people })
    }

    /// What this phone holds of the words as spelled, in the kinds where it holds none as typed.
    private func besideTyped(_ finds: [SearchFind]) -> [SearchFind] {
        let typed = Set(local.map(\.kind))
        return finds.filter { !typed.contains($0.kind) }
    }

    /// People and settings are this phone's alone. Of Life's answers the computer knows more: those as spelled wait for its
    /// first read, and show only when neither holds one as typed.
    private func meantNow(beside found: [SearchFind]) -> [SearchFind] {
        let up = Set(sections.map(\.kind) + found.map(\.kind))
        return besideTyped(meant).filter {
            $0.kind == .people || $0.kind == .settings || !pending.contains(.fast) && !up.contains($0.kind)
        }
    }

    private mutating func dropCarried(for found: [SearchFind]) {
        isCarrying = false
        let typed = Set(found.filter { $0.holds(tokens) }.map(\.kind))
        let kept = finds.filter {
            !carried.contains($0.id) || $0.holds(spelled) && !typed.contains($0.kind)
        }
        guard kept.count < finds.count else { return }
        sections = []
        add(kept)
    }

    /// The directory gave no answer: that is said, never "Nothing found".
    public mutating func missDirectory() { if directory == .awaited { directory = .missing } }

    /// What this phone kept back shows now: the first read is late.
    public mutating func showHeld() { add([], with: true) }

    private mutating func add(_ finds: [SearchFind], with isHeldToo: Bool) {
        let all = isHeldToo ? held + finds : finds
        if isHeldToo { held = [] }
        add(all)
    }

    private mutating func add(_ found: [SearchFind]) {
        for kind in SearchKind.allCases {
            var new: [SearchFind] = []
            let index = sections.firstIndex { $0.kind == kind }
            var known = index.map { sections[$0].finds } ?? []
            var ids = Set(known.map(\.id))
            for find in found where find.kind == kind && ids.insert(find.id).inserted {
                // Only looks at one window need comparing with each other.
                if kind == .screen, known.contains(where: find.isSameLook) { continue }
                known.append(find)
                new.append(find)
            }
            guard !new.isEmpty else { continue }
            if let index {
                sections[index].finds += new
                if index == sections.count - 1 {
                    sections[index].shown = min(sections[index].finds.count, Self.rowsShown)
                }
            } else {
                sections.append(Section(kind: kind, finds: new))
            }
        }
    }
}
