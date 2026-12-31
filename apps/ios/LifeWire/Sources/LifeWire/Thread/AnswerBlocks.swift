import Foundation

// Mirror of `apps/server/src/wire/answer-blocks.ts` (catalog 8), the source of truth: change that file first, then this.

/// One of Life's components in an answer: a fenced block, ```` ```life:<kind> ````, around its JSON
/// (`wire/answer-blocks.ts`, the one catalog). The server requests every block before the phone sees it; this reads the
/// shapes it draws and drops any other: an unknown kind, a kind newer than `catalog`, bad JSON. Nothing in a block acts
/// but Life's own items.
public enum LifeBlock: Equatable, Sendable {
    /// One quick contact to call: person (circle) or organization (rounded square) avatar, name, bold phone number,
    /// optional Life ref, and a safe `tel:` URL built strictly from the number (never a raw URL from the wire).
    public struct Contact: Equatable, Sendable, Identifiable {
        public var id: String { "\(name)|\(number)|\(ref ?? "")" }
        public let name: String
        public let number: String
        public let kind: Party.Kind
        public let ref: String?

        public init(name: String, number: String, kind: Party.Kind = .person, ref: String? = nil) {
            self.name = name
            self.number = number
            self.kind = kind
            self.ref = ref
        }

        /// Dialable `tel:` URL built strictly from ASCII digits and an optional leading `+` (7–15 digits).
        public var dialURL: URL? { Self.dialURL(for: number) }

        /// Profile URL (`life:<ref>`) when this contact is linked to a resolved person or organization in Life.
        public var profileURL: URL? { ref.flatMap { URL(string: "life:\($0)") } }

        public static func dialURL(for number: String) -> URL? {
            let trimmed = number.trimmingCharacters(in: .whitespacesAndNewlines)
            guard trimmed.wholeMatch(of: /\+?[0-9\s().-]+/) != nil else { return nil }
            let hasPlus = trimmed.hasPrefix("+")
            let digits = trimmed.filter(\.isASCII).filter(\.isNumber)
            guard digits.count >= 7, digits.count <= 15 else { return nil }
            return URL(string: "tel:\(hasPlus ? "+" : "")\(digits)")
        }
    }
    /// One web link card: safe http(s) URL with optional title, keyFact and short line.
    public struct WebLink: Equatable, Sendable, Identifiable {
        public var id: String { "\(url.absoluteString)|\(title ?? "")" }
        public let url: URL
        public let title: String?
        public let keyFact: String?
        public let line: String?

        public init(url: URL, title: String? = nil, keyFact: String? = nil, line: String? = nil) {
            (self.url, self.title, self.keyFact, self.line) = (url, title, keyFact, line)
        }
    }
    public struct Place: Equatable, Sendable {
        public let address, name: String

        public init(address: String, name: String) { (self.address, self.name) = (address, name) }
    }
    /// One of the 1 to 4 questions a `question` block asks.
    public struct Question: Equatable, Sendable {
        public struct Answer: Equatable, Sendable {
            public let answer: String
            /// What it means for him, one sentence.
            public let why: String?
            public init(answer: String, why: String? = nil) { (self.answer, self.why) = (answer, why) }
        }
        /// What it is called on its answered line and in his reply; one alone may have none.
        public let name: String?
        /// Its words; one alone may be asked in the words before the block.
        public let question: String?
        /// Life's own pick first.
        public let answers: [Answer]
        public let recommended: String?
        public let isSeveral: Bool
        /// Bare answers, drawn as two buttons.
        public let isPlain: Bool

        public init(
            name: String? = nil, question: String? = nil, answers: [Answer], recommended: String? = nil,
            isSeveral: Bool = false, isPlain: Bool = false
        ) {
            (self.name, self.question, self.recommended) = (name, question, recommended)
            // One answer written twice is one row.
            let once = answers.enumerated().filter { at, answer in
                !answers[..<at].contains { $0.answer == answer.answer }
            }.map(\.element)
            self.answers = once.filter { $0.answer == recommended } + once.filter { $0.answer != recommended }
            (self.isSeveral, self.isPlain) = (isSeveral, isPlain)
        }

        /// Several ticked answers as his one answer (`ticked(in:)` reads it back).
        public func words(ticked: Set<String>) -> String {
            answers.map(\.answer).filter(ticked.contains).joined(separator: ", ")
        }

        /// Which answers `words` ticked, whatever commas they hold; none when they are his own.
        public func ticked(in words: String) -> Set<String> {
            (1..<(1 << answers.count)).map { bits in
                Set(answers.indices.filter { bits & (1 << $0) != 0 }.map { answers[$0].answer })
            }
            .filter { self.words(ticked: $0) == words }.min { $0.count < $1.count } ?? []
        }
    }
    /// An older question Life closed itself: all of entry `entry`'s, or the one of them named; `how` Life knows.
    public struct SettledQuestion: Equatable, Sendable {
        public let entry: Int
        public let name, how: String?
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
    case contact([Contact])
    case files([ThreadFile])
    case items([String])
    case links([WebLink])
    case pictures([String])
    case place(Place)
    case questions([Question])
    case settings(keys: [String]?)
    case visual(Visual)

    /// The version of Life's blocks this phone draws, sent with every ask.
    public static let catalog = 8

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
        case "contact":
            guard let contacts = Self.contacts(o) else { return nil }
            self = .contact(contacts)
        case "files":
            guard let files = Self.files(body) else { return nil }
            self = .files(files)
        case "items": self = .items(refs(body))
        case "links":
            guard let links = Self.links(o) else { return nil }
            self = .links(links)
        case "pictures": self = .pictures(strings(body) ?? [])
        case "settings":
            self = .settings(keys: strings(o["keys"]))
        case "place":
            guard let name = string("name"), let address = string("address") else { return nil }
            self = .place(Place(address: address, name: name))
        case "question":
            guard let questions = Self.questions(o) else { return nil }
            self = .questions(questions)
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

    /// A `files` body's files (1 to 10), whole or not at all: an id names a folder on this phone, so nothing else is one.
    private static func files(_ body: Any) -> [ThreadFile]? {
        guard let items = body as? [[String: Any]], (1...10).contains(items.count) else { return nil }
        let files = items.compactMap { item -> ThreadFile? in
            guard let id = item["file"] as? String, id.wholeMatch(of: /file_[0-9a-f]{64}/) != nil,
                let name = item["name"] as? String, !name.isEmpty
            else { return nil }
            return ThreadFile(
                id: id, name: name, type: item["type"] as? String ?? "application/octet-stream",
                size: item["size"] as? Int)
        }
        return files.count == items.count ? files : nil
    }

    /// A `contact` body's contacts (1 to 8): accepts either `{contacts: [...]}` or a single `{name, number, ...}`.
    private static func contacts(_ body: [String: Any]) -> [Contact]? {
        let items: [[String: Any]]
        if let list = body["contacts"] as? [[String: Any]] {
            items = list
        } else if body["contacts"] == nil, body["name"] != nil || body["number"] != nil {
            items = [body]
        } else {
            return nil
        }
        guard !items.isEmpty, items.count <= 8 else { return nil }
        let parsed = items.compactMap { item -> Contact? in
            guard
                let rawName = (item["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                !rawName.isEmpty, rawName.count <= 120,
                let rawNumber = (item["number"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                !rawNumber.isEmpty, rawNumber.count <= 40,
                Contact.dialURL(for: rawNumber) != nil
            else { return nil }
            let rawRef = (item["ref"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let bareRef: String? = rawRef.flatMap { r in
                guard !r.isEmpty else { return nil }
                return r.hasPrefix("life:") ? String(r.dropFirst(5)) : r
            }
            let kind: Party.Kind
            if let rawKind = item["kind"] as? String {
                switch rawKind {
                case "person": kind = .person
                case "organization": kind = .organization
                default: return nil
                }
            } else if bareRef?.hasPrefix("organization:") == true {
                kind = .organization
            } else {
                kind = .person
            }
            return Contact(name: rawName, number: rawNumber, kind: kind, ref: bareRef)
        }
        return parsed.count == items.count ? parsed : nil
    }

    /// A `links` body's web links (1 to 8): accepts `{links: [...]}` or a single `{url, ...}`, strictly http(s).
    private static func links(_ body: [String: Any]) -> [WebLink]? {
        let items: [[String: Any]]
        if let list = body["links"] as? [[String: Any]] {
            items = list
        } else if body["links"] == nil, body["url"] != nil {
            items = [body]
        } else {
            return nil
        }
        guard !items.isEmpty, items.count <= 8 else { return nil }
        let parsed = items.compactMap { item -> WebLink? in
            guard
                let rawURL = (item["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                !rawURL.isEmpty, rawURL.count <= 2000,
                let url = URL(string: rawURL),
                let scheme = url.scheme?.lowercased(), scheme == "https" || scheme == "http",
                let host = url.host(), !host.isEmpty
            else { return nil }
            func opt(_ key: String, max: Int) -> String? {
                guard let value = (item[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
                    !value.isEmpty, value.count <= max
                else { return nil }
                return value
            }
            return WebLink(
                url: url,
                title: opt("title", max: 120),
                keyFact: opt("keyFact", max: 80),
                line: opt("line", max: 200)
            )
        }
        return parsed.count == items.count ? parsed : nil
    }

    /// A `question` body's questions; nil when it asks none (it only settles older ones) or one does not read whole.
    private static func questions(_ body: [String: Any]) -> [Question]? {
        if let answers = (body["answers"] as? [Any])?.compactMap({ $0 as? String }), Set(answers).count >= 2 {
            return [
                Question(
                    answers: answers.map { .init(answer: $0) }, recommended: body["recommended"] as? String,
                    isPlain: true)
            ]
        }
        guard let items = body["questions"] as? [[String: Any]], !items.isEmpty else { return nil }
        let questions = items.compactMap { item -> Question? in
            let answers = (item["answers"] as? [[String: Any]] ?? []).compactMap { answer in
                (answer["answer"] as? String).map { Question.Answer(answer: $0, why: answer["why"] as? String) }
            }
            let (name, question) = (item["name"] as? String, item["question"] as? String)
            guard Set(answers.map(\.answer)).count >= 2, items.count == 1 || (name != nil && question != nil) else {
                return nil
            }
            return Question(
                name: name, question: question, answers: answers, recommended: item["recommended"] as? String,
                isSeveral: item["several"] as? Bool ?? false)
        }
        return questions.count == items.count ? questions : nil
    }

    /// The older questions `answer`'s blocks settle; the blocks themselves draw nothing for it.
    public static func settledQuestions(in answer: String) -> [SettledQuestion] {
        guard answer.contains("\"settles\"") else { return [] }
        return AnswerPart.bodies(of: "question", in: answer).flatMap { body in
            (body["settles"] as? [[String: Any]] ?? []).compactMap { settled in
                (settled["entry"] as? Int).map {
                    SettledQuestion(entry: $0, name: settled["name"] as? String, how: settled["how"] as? String)
                }
            }
        }
    }
}

extension ThreadFile {
    /// The file a `pictures` ref names when it is a picture an agent made (`keep_file`), under the one name it has on
    /// Life's computer and here; nil for any other ref.
    public static func madePicture(_ ref: String) -> ThreadFile? {
        guard let match = ref.wholeMatch(of: /(?:life:)?file:(file_[0-9a-f]{64})(?:#.*)?/) else { return nil }
        return ThreadFile(id: String(match.1), name: "picture", type: "image/*")
    }

    /// The size Life wrote after a made picture's ref (`#1536x1024`), so its room is final before its bytes come.
    public static func pictureSize(_ ref: String) -> (width: Int, height: Int)? {
        guard let match = ref.firstMatch(of: /#(\d{1,6})x(\d{1,6})$/), let width = Int(match.1),
            let height = Int(match.2), width > 0, height > 0
        else { return nil }
        return (width, height)
    }
}

/// A stretch of an answer: Markdown, or one of Life's blocks.
public enum AnswerPart: Equatable, Sendable {
    case markdown(String)
    case block(LifeBlock)

    /// An answer's parts in order. A fence of any indent, with ``` or ~~~, whose first word is `life:<kind>`, is a block
    /// (shown when it reads, dropped when it does not), never Markdown. Life requests every block of an answer before it
    /// sends it (`checkedBlockOf`), so each one that reads is drawn; of blocks that ask, the first alone
    /// (`openQuestionsOf` on the server).
    public static func parts(of text: String) -> [AnswerPart] {
        var hasAsked = false
        return read(text).filter { part in
            guard case .block(.questions) = part else { return true }
            defer { hasAsked = true }
            return !hasAsked
        }
    }

    private static func read(_ text: String) -> [AnswerPart] {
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

    /// The bodies of `text`'s closed blocks of `kind`.
    fileprivate static func bodies(of kind: String, in text: String) -> [[String: Any]] {
        scan(text).compactMap { piece in
            guard case .fence(kind, let json, true) = piece else { return nil }
            return try? JSONSerialization.jsonObject(with: json) as? [String: Any]
        }
    }

    enum Piece {
        case prose(String)
        case fence(kind: String, json: Data, isClosed: Bool)
    }

    static func scan(_ text: String) -> [Piece] {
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
        let query = place.address.isEmpty ? place.name : "\(place.name), \(place.address)"
        parts?.queryItems = [URLQueryItem(name: "q", value: query)]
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
