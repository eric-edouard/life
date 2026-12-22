import Foundation

// Mirror of `apps/server/src/wire/answer-blocks.ts` (catalog 5), the source of truth: change that file first, then this.

/// One of Life's components in an answer: a fenced block, ```` ```life:<kind> ````, around its JSON
/// (`wire/answer-blocks.ts`, the one catalog). The server requests every block before the phone sees it; this reads the
/// shapes it draws and drops any other: an unknown kind, a kind newer than `catalog`, bad JSON. Nothing in a block acts
/// but Life's own items.
public enum LifeBlock: Equatable, Sendable {
    public struct Document: Equatable, Sendable {
        public let from, kind, title: String
        public let lines: [String]
        public let total: String?
    }
    public struct Phrase: Equatable, Sendable, Identifiable {
        public var id: String { text }
        public let lang, mine, text: String
        public let to: String?
    }
    public struct Place: Equatable, Sendable {
        public let address, name: String

        public init(address: String, name: String) { (self.address, self.name) = (address, name) }
    }
    public struct Question: Equatable, Sendable {
        public let answers: [String]
        public let recommended: String?
    }
    /// One setting offered where it helps: `key` the setting, `label` the question, sent as his words on a tap.
    public struct Offer: Equatable, Sendable {
        public let key, label: String
    }
    public struct Table: Equatable, Sendable {
        public let columns: [String]
        public let rows: [[String]]
        public let total: String?
    }
    public struct Visual: Equatable, Sendable {
        public static let maxHTMLBytes = 64_000
        public static let maxFallbackBytes = 1_000
        public static let maxRefs = 20

        public let html: String
        public let fallback: String
        public let title: String?
        public let refs: [String]

        public init(html: String, fallback: String, title: String? = nil, refs: [String] = []) {
            self.html = html
            self.fallback = fallback
            self.title = title
            self.refs = refs
        }

        /// Defensive factory enforcing UTF-8 byte limits and normalizing `life:` refs to bare form.
        public static func validated(html: String?, fallback: String?, title: String? = nil, refs: [String]? = nil)
            -> Visual?
        {
            guard let rawHTML = html?.trimmingCharacters(in: .whitespacesAndNewlines),
                !rawHTML.isEmpty,
                rawHTML.utf8.count <= maxHTMLBytes,
                let rawFallback = fallback?.trimmingCharacters(in: .whitespacesAndNewlines),
                !rawFallback.isEmpty,
                rawFallback.utf8.count <= maxFallbackBytes
            else { return nil }
            if let refs, refs.count > maxRefs { return nil }
            let normalizedRefs = (refs ?? []).map {
                $0.hasPrefix("life:") ? String($0.dropFirst(5)) : $0
            }.filter { !$0.isEmpty }
            let trimmedTitle = title?.trimmingCharacters(in: .whitespacesAndNewlines)
            return Visual(
                html: rawHTML,
                fallback: rawFallback,
                title: trimmedTitle?.isEmpty == true ? nil : trimmedTitle,
                refs: normalizedRefs
            )
        }
    }

    /// Defensive `Decodable` wrapper for `Visual?` on wire models (`RequestForOwner`): missing, `null`, malformed,
    /// or oversized visuals decode cleanly as `nil` instead of failing the enclosing record decode.
    @propertyWrapper
    public struct LossyVisual: Decodable, Equatable, Sendable {
        public var wrappedValue: Visual?

        public init(wrappedValue: Visual? = nil) {
            self.wrappedValue = wrappedValue
        }

        private struct WirePayload: Decodable {
            let html: String?
            let fallback: String?
            let title: String?
            let refs: [String]?
        }

        public init(from decoder: any Decoder) throws {
            let container = try decoder.singleValueContainer()
            guard !container.decodeNil() else {
                wrappedValue = nil
                return
            }
            let payload: WirePayload
            do {
                payload = try container.decode(WirePayload.self)
            } catch {
                wrappedValue = nil
                return
            }
            wrappedValue = Visual.validated(
                html: payload.html, fallback: payload.fallback, title: payload.title, refs: payload.refs
            )
        }
    }
    case document(Document)
    case items([String])
    case phrase(Phrase)
    case pictures([String])
    case place(Place)
    case question(Question)
    case settings(keys: [String]?, offer: Offer?)
    case table(Table)
    case timeline(Timeline)
    case visual(Visual)
    /// Several people a name could be, drawn as face tiles; a tap sends the tile's words, `<name> (<line>)`, as his words.
    case whichPerson([Party])

    /// The version of Life's blocks this phone draws, sent with every ask.
    public static let catalog = 5

    public init?(kind: String, json: Data) {
        guard let body = try? JSONSerialization.jsonObject(with: json, options: .fragmentsAllowed) else { return nil }
        let o = body as? [String: Any] ?? [:]
        func string(_ key: String) -> String? { (o[key] as? String).flatMap { $0.isEmpty ? nil : $0 } }
        func strings(_ value: Any?) -> [String]? { (value as? [Any])?.compactMap { $0 as? String } }
        // An `items` block writes its refs `life:<ref>` (bare is the same ref, as the server takes it); the app holds them bare.
        func refs(_ value: Any?) -> [String] {
            (strings(value) ?? []).map { $0.hasPrefix("life:") ? String($0.dropFirst(5)) : $0 }
        }
        switch kind {
        case "items": self = .items(refs(body))
        case "pictures": self = .pictures(strings(body) ?? [])
        case "settings":
            let offer = (o["offer"] as? [String: Any]).flatMap { o in
                (o["key"] as? String).flatMap { key in (o["label"] as? String).map { Offer(key: key, label: $0) } }
            }
            self = .settings(keys: strings(o["keys"]), offer: offer)
        case "place":
            guard let name = string("name"), let address = string("address") else { return nil }
            self = .place(Place(address: address, name: name))
        case "phrase":
            guard let lang = string("lang"), let mine = string("mine"), let text = string("text") else { return nil }
            self = .phrase(Phrase(lang: lang, mine: mine, text: text, to: string("to")))
        case "question":
            guard let answers = strings(o["answers"]), answers.count >= 2 else { return nil }
            self = .question(Question(answers: answers, recommended: string("recommended")))
        case "table":
            guard let columns = strings(o["columns"]), let rows = o["rows"] as? [[Any]] else { return nil }
            self = .table(
                Table(columns: columns, rows: rows.map { $0.map(Self.cell) }, total: (o["total"]).map(Self.cell)))
        case "document":
            guard let from = string("from"), let kind = string("kind"), let title = string("title"),
                let lines = o["lines"] as? [Any]
            else { return nil }
            self = .document(
                Document(
                    from: from, kind: kind, title: title, lines: lines.map(Self.cell), total: o["total"].map(Self.cell))
            )
        case "which_person":
            guard let people = Self.people(o["people"]) else { return nil }
            self = .whichPerson(people)
        case "timeline":
            guard let timeline = Timeline(rows: o["items"]) else { return nil }
            self = .timeline(timeline)
        case "visual":
            guard let rawHTML = string("html")?.trimmingCharacters(in: .whitespacesAndNewlines),
                !rawHTML.isEmpty,
                rawHTML.utf8.count <= Visual.maxHTMLBytes,
                let rawFallback = string("fallback")?.trimmingCharacters(in: .whitespacesAndNewlines),
                !rawFallback.isEmpty,
                rawFallback.utf8.count <= Visual.maxFallbackBytes
            else { return nil }
            let rawRefs: [String]
            if let value = o["refs"] {
                guard let parsed = strings(value), parsed.count <= Visual.maxRefs else { return nil }
                rawRefs = refs(parsed).filter { !$0.isEmpty }
            } else {
                rawRefs = []
            }
            let title = string("title")?.trimmingCharacters(in: .whitespacesAndNewlines)
            if let title, title.count > 120 { return nil }
            self = .visual(Visual(html: rawHTML, fallback: rawFallback, title: title, refs: rawRefs))
        default: return nil
        }
        if case .items(let refs) = self, refs.isEmpty { return nil }
        if case .pictures(let refs) = self, refs.isEmpty { return nil }
    }

    /// A `which_person` body's people: each a `Party` with an `unknown:` ref, two at least. A tile may name someone Life
    /// does not hold (a contact), so its ref is `unknown:` plus its words, `<name> (<line>)` (`whichPersonWords`). Nil
    /// when any of them is missing, so a block that does not read whole is dropped; a name twice is the server's to
    /// refuse.
    private static func people(_ value: Any?) -> [Party]? {
        guard let tiles = value as? [[String: Any]] else { return nil }
        let people = tiles.compactMap { tile -> Party? in
            guard let name = tile["name"] as? String, !name.isEmpty,
                let line = tile["line"] as? String, !line.isEmpty
            else { return nil }
            return Party(
                ref: "unknown:\(name) (\(line))", name: name, kind: .person, line: line, picture: nil)
        }
        guard people.count == tiles.count, people.count >= 2 else { return nil }
        return people
    }

    /// What a `which_person` tile's tap sends as his words: `<name> (<line>)`, its ref without the `unknown:`.
    public static func whichPersonWords(of party: Party) -> String { "\(party.name) (\(party.line ?? ""))" }

    /// A cell as it reads: a number without a needless ".0".
    private static func cell(_ value: Any) -> String {
        if let n = value as? NSNumber, !(value is String) {
            return n.doubleValue == n.doubleValue.rounded() ? String(n.intValue) : String(n.doubleValue)
        }
        return value as? String ?? ""
    }
}

/// A stretch of an answer: Markdown, or one of Life's blocks.
public enum AnswerPart: Equatable, Sendable {
    case markdown(String)
    case block(LifeBlock)

    /// An answer's parts in order. A fence of any indent, with ``` or ~~~, whose first word is `life:<kind>`, is a block
    /// (shown when it reads, dropped when it does not), never Markdown. Life requests every block of an answer before it
    /// sends it (`checkedBlockOf`), so each one that reads is drawn.
    public static func parts(of text: String) -> [AnswerPart] {
        scan(text).compactMap { piece in
            switch piece {
            case .prose(let text): return .markdown(text)
            case .fence(let kind, let json, let isClosed):
                // An unclosed `visual` fence never executes (prevents truncated/stored fragments from rendering).
                if kind == "visual", !isClosed { return nil }
                return LifeBlock(kind: kind, json: json).map(AnswerPart.block)
            }
        }
    }

    private enum Piece {
        case prose(String)
        case fence(kind: String, json: Data, isClosed: Bool)
    }

    private static func scan(_ text: String) -> [Piece] {
        var parts: [Piece] = []
        var prose: [Substring] = []
        func flush() {
            let joined = prose.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !joined.isEmpty { parts.append(.prose(joined)) }
            prose = []
        }
        var lines = text.split(separator: "\n", omittingEmptySubsequences: false)[...]
        // A fence inside a blockquote is a fence too: its quote marks are not part of it.
        func unquoted(_ line: Substring) -> Substring {
            var t = line
            while t.drop(while: { $0 == " " }).first == ">" {
                t = t.drop { $0 == " " }.dropFirst().drop { $0 == " " }
            }
            return t
        }
        while let line = lines.popFirst() {
            let t = unquoted(line).drop { $0 == " " || $0 == "\t" }
            guard let fence = t.first, fence == "`" || fence == "~" else { prose.append(line); continue }
            let ticks = t.prefix { $0 == fence }
            let info = t.dropFirst(ticks.count).trimmingCharacters(in: .whitespaces)
            guard ticks.count >= 3, info.hasPrefix("life:") else { prose.append(line); continue }
            let kind = String(info.dropFirst(5).prefix { !$0.isWhitespace })
            var body: [Substring] = []
            var isClosed = false
            while let next = lines.popFirst() {
                let n = unquoted(next).drop { $0 == " " || $0 == "\t" }
                if n.prefix(while: { $0 == fence }).count >= ticks.count,
                    n.drop(while: { $0 == fence }).allSatisfy(\.isWhitespace)
                {
                    isClosed = true
                    break
                }
                body.append(unquoted(next))
            }
            flush()
            parts.append(.fence(kind: kind, json: Data(body.joined(separator: "\n").utf8), isClosed: isClosed))
        }
        flush()
        return parts
    }
}

/// A maps app a place opens in: Apple Maps and Google Maps, each offered when it is on the phone.
public enum MapsApp: CaseIterable, Sendable {
    case apple, google

    public var name: String {
        switch self {
        case .apple: "Apple Maps"
        case .google: "Google Maps"
        }
    }

    /// The scheme `canOpenURL` asks about (listed in the app's `LSApplicationQueriesSchemes`).
    public var probe: URL? {
        URL(string: self == .apple ? "maps://" : "comgooglemaps://")
    }

    /// The place searched by its name and address in this app.
    public func url(for place: LifeBlock.Place) -> URL? {
        var parts = URLComponents(string: self == .apple ? "https://maps.apple.com/" : "comgooglemaps://")
        parts?.queryItems = [URLQueryItem(name: "q", value: "\(place.name), \(place.address)")]
        return parts?.url
    }

    /// The apps to offer, in this order; with neither on the phone, Apple Maps, which opens in the browser.
    public static func offered(isInstalled: (MapsApp) -> Bool) -> [MapsApp] {
        let installed = allCases.filter(isInstalled)
        return installed.isEmpty ? [.apple] : installed
    }
}

extension KeyedDecodingContainer {
    /// Allows `@LifeBlock.LossyVisual` properties to succeed with `nil` when `"visual"` is absent or malformed.
    public func decode(_ type: LifeBlock.LossyVisual.Type, forKey key: Key) throws -> LifeBlock.LossyVisual {
        do {
            return try decodeIfPresent(type, forKey: key) ?? LifeBlock.LossyVisual(wrappedValue: nil)
        } catch {
            return LifeBlock.LossyVisual(wrappedValue: nil)
        }
    }
}
