import Foundation

// Mirror of `apps/server/src/records/answer-blocks.ts` (catalog 2), the source of truth: change that file first, then this.

/// One of Life's components in an answer: a fenced block, ```` ```life:<kind> ````, around its JSON
/// (`records/answer-blocks.ts`, the one catalog). The server checks every block before the phone sees it; this reads the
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
    case document(Document)
    case items([String])
    case phrase(Phrase)
    case pictures([String])
    case place(Place)
    /// Someone's profile, by ref: phone-made only (`LifeThread.showProfile`), never in the server's catalog, which drops
    /// a kind it lacks before the phone sees it.
    case profile(String)
    case question(Question)
    case settings(keys: [String]?, offer: Offer?)
    case table(Table)
    /// Several people a name could be, drawn as face tiles; a tap sends the tile's words, `<name> (<line>)`, as his words.
    case whichPerson([Party])

    /// The version of Life's blocks this phone draws, sent with every ask.
    public static let catalog = 2

    /// A block as the server sent it: its kind and its JSON with keys sorted, so a fence and a `block` line compare equal.
    public static func key(kind: String, json: Data) -> String? {
        guard let body = try? JSONSerialization.jsonObject(with: json, options: .fragmentsAllowed),
            let data = try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys, .fragmentsAllowed])
        else { return nil }
        return kind + ":" + String(decoding: data, as: UTF8.self)
    }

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
        case "profile":
            guard let ref = body as? String, !ref.isEmpty else { return nil }
            self = .profile(ref)
        case "which_person":
            guard let people = Self.people(o["people"]) else { return nil }
            self = .whichPerson(people)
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
        guard people.count == tiles.count, people.count >= 2 else {
            return nil
        }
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
    /// (shown when it reads, dropped when it does not), never Markdown. With `sent`, only a block whose key the server
    /// streamed is drawn: a fence the model wrote that the server never checked is dropped (nil: every one, for live text).
    public static func parts(of text: String, sent: Set<String>? = nil) -> [AnswerPart] {
        scan(text).compactMap { piece in
            switch piece {
            case .prose(let text): return .markdown(text)
            case .fence(let kind, let json):
                guard
                    sent.map({ set in LifeBlock.key(kind: kind, json: json).map { set.contains($0) } == true }) ?? true,
                    let block = LifeBlock(kind: kind, json: json)
                else { return nil }
                return .block(block)
            }
        }
    }

    /// The keys of the blocks that read in an answer (`LifeBlock.key`): an answer read from Life's thread was checked
    /// whole by the server, so every one of them is drawn.
    public static func blockKeys(of text: String) -> [String] {
        scan(text).compactMap { piece in
            guard case .fence(let kind, let json) = piece, LifeBlock(kind: kind, json: json) != nil else { return nil }
            return LifeBlock.key(kind: kind, json: json)
        }
    }

    private enum Piece {
        case prose(String)
        case fence(kind: String, json: Data)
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
            while let next = lines.popFirst() {
                let n = unquoted(next).drop { $0 == " " || $0 == "\t" }
                if n.prefix(while: { $0 == fence }).count >= ticks.count,
                    n.drop(while: { $0 == fence }).allSatisfy(\.isWhitespace)
                {
                    break
                }
                body.append(unquoted(next))
            }
            flush()
            parts.append(.fence(kind: kind, json: Data(body.joined(separator: "\n").utf8)))
        }
        flush()
        return parts
    }
}
