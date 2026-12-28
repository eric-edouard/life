import Foundation
import Wire

/// How close someone is to him, as Life judged it (`ClosenessLevel`, `records/observation.ts`), closest first.
public enum ClosenessLevel: String, UnknownTolerant, Sendable, CaseIterable {
    case inner, regular, acquaintance, faded
    case unknown

    /// Its word on a person's page: "Close", "Regular", "Acquaintance", "Faded".
    public var word: String? {
        switch self {
        case .inner: "Close"
        case .regular: "Regular"
        case .acquaintance: "Acquaintance"
        case .faded: "Faded"
        case .unknown: nil
        }
    }
}

/// Someone on the People list (`PersonRow`, `memory/person-now.ts`): the party, how close (none until judged), their
/// last exchange with him, and whether anything with them needs him.
public struct PersonRow: Decodable, Sendable, Equatable, Identifiable {
    public let party: Party
    public let level: ClosenessLevel?
    public let lastExchangeAt: Date?
    public let needsYou: Bool

    public var id: String { party.ref }

    private enum Key: String, CodingKey { case level, lastExchangeAt, needsYou }

    /// The party's fields and the row's side by side, as Life writes them.
    public init(from decoder: any Decoder) throws {
        party = try Party(from: decoder)
        let container = try decoder.container(keyedBy: Key.self)
        level = try container.decodeIfPresent(ClosenessLevel.self, forKey: .level)
        lastExchangeAt = try container.decodeIfPresent(Date.self, forKey: .lastExchangeAt)
        needsYou = try container.decodeIfPresent(Bool.self, forKey: .needsYou) ?? false
    }

    /// "Close · last exchange Tue 17 Nov": how close and when they last wrote or spoke, what of it Life knows.
    public func standing(locale: Locale = .current, timeZone: TimeZone = .current) -> String? {
        let last = lastExchangeAt.map { "last exchange " + SaidWords.day($0, locale: locale, timeZone: timeZone) }
        let words = [level?.word, last].compactMap(\.self)
        guard !words.isEmpty else { return nil }
        let line = words.joined(separator: " · ")
        return line.prefix(1).uppercased() + line.dropFirst()
    }
}

/// `read_people_and_organizations` with no name: his directory's people and organizations and everyone with a page, in
/// Life's order (closest first, the newest exchange first inside a level, the unjudged last).
public struct PeopleList: Decodable, Sendable, Equatable, VersionedRead {
    public let version: String?

    public let people: [PersonRow]

    /// Which of them the list shows: the people, or the organizations.
    public enum Kind: Hashable, Sendable, CaseIterable {
        case people, organizations

        /// Whether Life reads that party as one of these: an organization is one, a person (or a kind this build does
        /// not know) is not.
        fileprivate func holds(_ party: Party.Kind) -> Bool { (party == .organization) == (self == .organizations) }
    }

    /// A run of rows under one label: a letter of the A to Z, or the closest rows' group above them.
    public struct Group: Identifiable, Equatable, Sendable {
        public let label: String
        /// What the list's index shows for it: its letter, nothing for the closest rows' group.
        public let indexLabel: String?
        public let rows: [PersonRow]
        public var id: String { label }
    }

    /// The closest rows' group above the letters (`NavV3PeoplePhone`).
    public static let close = "Close to you"

    /// What the list shows of `kind`: with nothing typed, "Close to you" (the `.inner` level, in Life's order) then
    /// every row of that kind A to Z ("#" for a name that starts otherwise), by name under each letter; with `query`
    /// (his words, case and accents aside), the rows whose name holds them, one group per letter. A row closest to him
    /// is in both the first group and its letter's.
    public func sections(kind: Kind, query: String) -> [Group] {
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let rows = people.filter { kind.holds($0.party.kind) }
        let found = query.isEmpty ? rows : rows.filter { $0.party.name.localizedStandardContains(query) }
        let byName: (PersonRow, PersonRow) -> Bool = {
            $0.party.name.localizedStandardCompare($1.party.name) == .orderedAscending
        }
        let letters = Dictionary(grouping: found) { Self.letter(of: $0.party.name) }
            .sorted { $0.key.localizedStandardCompare($1.key) == .orderedAscending }
            .map { Group(label: $0.key, indexLabel: $0.key, rows: $0.value.sorted(by: byName)) }
        guard query.isEmpty else { return letters }
        let close = rows.filter { $0.level == .inner }
        return close.isEmpty ? letters : [Group(label: Self.close, indexLabel: nil, rows: close)] + letters
    }

    /// How many rows of `kind` the list holds: the control's count.
    public func count(of kind: Kind) -> Int { people.filter { kind.holds($0.party.kind) }.count }

    /// A name's index letter: its first letter without accents, capital; "#" for a name that starts otherwise.
    public static func letter(of name: String) -> String {
        guard let first = name.first, first.isLetter else { return "#" }
        return String(first).folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil).uppercased()
    }
}

/// One of them read in full (`read_people_and_organizations` with a name, its part `now`, `personNowOf`): who they
/// are to him and how close, how to reach them, their details, what Life holds about them (`knows`), how each writes to
/// the other, their situation, and what is open with them. A list Life had no room for counts what it left out (`more`).
public struct PersonNow: Decodable, Sendable, Equatable {
    /// An app and their accounts on it, newest exchange first (`Reach`, `memory/reach.ts`).
    public struct Reach: Decodable, Sendable, Equatable, Identifiable {
        public struct Account: Decodable, Sendable, Equatable, Identifiable {
            public struct Open: Decodable, Sendable, Equatable {
                public let url: String
            }
            public let handle: String
            /// Their name on that app, else his Contacts' label ("Mobile"); none: the handle is its title.
            public let title: String?
            public let lastAt: Date?
            public let open: Open
            public var id: String { handle }
        }
        public let network: String
        public let label: String
        public internal(set) var accounts: [Account]
        public var id: String { network }
    }

    /// A detail of theirs as a field (`DetailNow`, `memory/person-now.ts`): a birthday with its next one, a home, a work,
    /// family, a handle reach does not cover.
    public struct Detail: Decodable, Sendable, Equatable {
        public enum Kind: String, UnknownTolerant, Sendable {
            case birthday, home, work, family, handles
            case unknown
        }
        public struct Next: Decodable, Sendable, Equatable {
            public let age: Int?
            public let day: String
            public let left: Int
        }
        public let kind: Kind
        public let text: String
        /// A home's city, as his Contacts hold it apart from the address (`text`); nil when they don't.
        public let city: String?
        public let next: Next?
        /// Where it comes from: `reach` for an account `now` had no room for in reach.
        public let from: String?
    }

    /// A part Life holds about them, the ref `fetch` opens and its first sentence.
    public struct Known: Decodable, Sendable, Equatable, Identifiable {
        public let part: String
        public let ref: String
        public let first: String
        public var id: String { ref }
    }

    /// A picture he can pick for them (`pictureChoicesOf`, `memory/party.ts`): the first of one source's.
    public struct PictureChoice: Decodable, Sendable, Equatable, Identifiable {
        public let id: String
        /// `contacts` or a source's name, what his pick writes (`pictureFrom`).
        public let source: String
    }

    /// A check as the profile needs it: its ref, the thread's read draws the rest.
    private struct Ref: Decodable { let ref: String }

    /// Someone at an organization, his word in its entry: their party, role, and the year or day they left.
    public struct Member: Decodable, Sendable, Equatable, Identifiable {
        public let party: Party
        public let role: String
        /// When they left (a year or a day), as written; none while they are there.
        public let until: String?
        public var id: String { party.ref }

        private enum Key: String, CodingKey { case party, role, until }

        public init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: Key.self)
            party = try container.decode(Party.self, forKey: .party)
            role = try container.decode(String.self, forKey: .role)
            // A year is a number, a day a string.
            if let year = try? container.decodeIfPresent(Int.self, forKey: .until) {
                until = String(year)
            } else {
                until = try container.decodeIfPresent(String.self, forKey: .until)
            }
        }

        /// Their line on the organization's page: the role, and when they left ("Fitter · until 2025").
        public var line: String { until.map { "\(role) · until \($0)" } ?? role }
    }

    /// The days they wrote to each other, counted by code (`exchangeYearsOf`, `memory/people/exchange-counts.ts`).
    public struct ExchangeCounts: Decodable, Sendable, Equatable {
        public struct Year: Decodable, Sendable, Equatable, Identifiable {
            public let year: Int
            /// The local days with a message.
            public let days: Int
            public var id: Int { year }
        }
        /// When the first counted message was written.
        public let firstAt: Date
        /// Oldest first; a year without a message is not there.
        public let daysByYear: [Year]
    }

    /// What their page starts with, written by Life from the situation (`PersonNow`, `memory/pages/person-now-pass.ts`).
    public struct Top: Decodable, Sendable, Equatable {
        /// A day as Life writes it ("2026-12-26"), whatever zone he is in.
        public struct Day: Decodable, Sendable, Hashable {
            private let noon: Date

            public init(from decoder: any Decoder) throws {
                let container = try decoder.singleValueContainer()
                let text = try container.decode(String.self)
                guard let day = Self(isoDay: text) else {
                    throw DecodingError.dataCorruptedError(in: container, debugDescription: "not a day: \(text)")
                }
                self = day
            }

            public init?(isoDay text: String) {
                let parts = text.split(separator: "-").compactMap { Int($0) }
                guard parts.count == 3,
                    let noon = Self.calendar.date(
                        from: DateComponents(year: parts[0], month: parts[1], day: parts[2], hour: 12))
                else { return nil }
                self.noon = noon
            }

            public init(date: Date, timeZone: TimeZone = .current) {
                var local = Calendar(identifier: .gregorian)
                local.timeZone = timeZone
                let comps = local.dateComponents([.year, .month, .day], from: date)
                self.noon =
                    Self.calendar.date(
                        from: DateComponents(year: comps.year, month: comps.month, day: comps.day, hour: 12)) ?? date
            }

            private static let calendar: Calendar = {
                var calendar = Calendar(identifier: .gregorian)
                calendar.timeZone = .gmt
                return calendar
            }()

            private static func style(_ locale: Locale) -> Date.FormatStyle {
                Date.FormatStyle(locale: locale, calendar: calendar, timeZone: .gmt)
            }

            /// "26 Dec".
            public func short(locale: Locale = .current) -> String {
                noon.formatted(Self.style(locale).day().month(.abbreviated))
            }
            /// "Saturday 26 December", as VoiceOver says it.
            public func spoken(locale: Locale = .current) -> String {
                noon.formatted(Self.style(locale).weekday(.wide).day().month(.wide))
            }
            /// "26".
            public func number(locale: Locale = .current) -> String { noon.formatted(Self.style(locale).day()) }
            /// "Dec".
            public func month(locale: Locale = .current) -> String {
                noon.formatted(Self.style(locale).month(.abbreviated))
            }
        }

        /// What is still ahead or unfinished.
        public struct Row: Decodable, Sendable, Equatable {
            public enum Kind: String, UnknownTolerant, Sendable {
                case coming, todo, open
                case unknown
            }
            public let kind: Kind
            public let date: Day?
            public let title: String
            public let text: String

            /// Its short label: the day it comes ("26 Dec"), "To do" or "Open".
            public func label(locale: Locale = .current) -> String {
                switch kind {
                case .coming: date?.short(locale: locale) ?? "Coming"
                case .todo: "To do"
                case .open, .unknown: "Open"
                }
            }
            /// The row as VoiceOver says it, its label first.
            public func spoken(locale: Locale = .current) -> String {
                let first = kind == .coming ? date?.spoken(locale: locale) : nil
                return [first ?? label(locale: locale), title, text].filter { !$0.isEmpty }.joined(separator: ". ")
            }
        }

        /// A recent day with them.
        public struct RecentDay: Decodable, Sendable, Hashable {
            public let date: Day
            public let title: String
            public let text: String
            /// Its words stay covered until he taps them. One that doesn't say is private.
            public let isPrivate: Bool

            private enum Key: String, CodingKey { case date, title, text, isPrivate }

            public init(from decoder: any Decoder) throws {
                let container = try decoder.container(keyedBy: Key.self)
                date = try container.decode(Day.self, forKey: .date)
                title = try container.decode(String.self, forKey: .title)
                text = try container.decode(String.self, forKey: .text)
                isPrivate = try container.decodeIfPresent(Bool.self, forKey: .isPrivate) ?? true
            }

            /// What a covered day says instead of its words.
            public static let cover = "Private, tap to show"

            /// The day as VoiceOver says it: never its words while they are covered.
            public func spoken(isCovered: Bool, locale: Locale = .current) -> String {
                let said = isCovered ? [Self.cover] : [title, text].filter { !$0.isEmpty }
                return ([date.spoken(locale: locale)] + said).joined(separator: ". ")
            }
        }

        public let headline: String
        public let text: String
        public let rows: [Row]
        /// Newest first.
        public let lately: [RecentDay]

        /// Whether its recent days fall in more than one month, so each day's number needs its month.
        public var spansMonths: Bool { Set(lately.map { $0.date.month() }).count > 1 }
    }

    /// An extra beside the text: one this app can't read is none, and never loses the page.
    struct Extra<Value: Decodable>: Decodable {
        let value: Value?
        init(from decoder: any Decoder) {
            do { value = try Value(from: decoder) } catch { value = nil }
        }
    }

    public let row: PersonRow
    public let reach: [Reach]
    public let details: [Detail]
    public let knows: [Known]
    /// The running matters with them, most pressing first.
    public let open: [MatterRow]
    /// Life's reading of who they are to him and where things stand (their situation), drawn as written.
    public let situation: [SituationPart]
    /// Pending requests about them on no matter, by ref: drawn live from the thread's read (`requestsForOwner`).
    public let asks: [String]
    public let more: [String: Int]
    /// The `reach` part's ref when `now` had no room for every account (`reach/<offset>` pages them all).
    public let moreReach: String?
    /// An organization's: the people he knows there, and its mail and web domains.
    public let members: [Member]
    public let domains: [String]
    /// The pictures he can pick from, one per source; none outside his directory (no pick can be written there).
    public let pictures: [PictureChoice]
    /// What the page starts with, for his phone alone; nil: none, and the situation is the page.
    public let top: Top?
    /// nil: nothing was counted (or this app can't read it), never zeros.
    public let exchangeCounts: ExchangeCounts?
    /// Under what the page starts with, for his phone alone; nil: none, or Life hides it.
    public let portrait: Portrait?
    /// Quiet annotations attached to this person by enabled plugins.
    public let annotations: [PluginAnnotation]

    private enum Key: String, CodingKey {
        case exchangeCounts, portrait, annotations
        case reach, details, knows, open, situation, requestsForOwner, more, moreReach, domains, pictures
        case members = "people"
        case top = "personNow"
    }

    public init(from decoder: any Decoder) throws {
        row = try PersonRow(from: decoder)
        let container = try decoder.container(keyedBy: Key.self)
        func list<T: Decodable>(_ key: Key) throws -> [T] { try container.decodeIfPresent([T].self, forKey: key) ?? [] }
        (reach, details, knows, open) = (try list(.reach), try list(.details), try list(.knows), try list(.open))
        situation = try list(.situation)
        asks = (try list(.requestsForOwner) as [Ref]).map(\.ref)
        more = try container.decodeIfPresent([String: Int].self, forKey: .more) ?? [:]
        moreReach = try container.decodeIfPresent(String.self, forKey: .moreReach)
        (members, domains, pictures) = (try list(.members), try list(.domains), try list(.pictures))
        top = try container.decodeIfPresent(Extra<Top>.self, forKey: .top)?.value
        exchangeCounts = try container.decodeIfPresent(Extra<ExchangeCounts>.self, forKey: .exchangeCounts)?.value
        portrait = try container.decodeIfPresent(Extra<Portrait>.self, forKey: .portrait)?.value
        annotations = try container.decodeIfPresent([PluginAnnotation].self, forKey: .annotations) ?? []
    }

    /// The facts line under who they are, what of it Life knows. Of a home, its city alone, never the address: someone beside
    /// him may read it. "Age 34, birthday 14 March · Nantes · In touch since 2019".
    public func facts(locale: Locale = .current, timeZone: TimeZone = .current) -> String? {
        let born = details.first { $0.kind == .birthday }.map { detail in
            let day = "irthday \(detail.shown(locale: locale).value)"
            return detail.next?.ageNow.map { "Age \($0), b\(day)" } ?? "B\(day)"
        }
        let home = details.first { $0.kind == .home && $0.city != nil }?.city
        let since = exchangeCounts.map {
            "In touch since "
                + $0.firstAt.formatted(
                    Date.FormatStyle(locale: locale, calendar: locale.calendar, timeZone: timeZone).year())
        }
        let words = [born, home, since].compactMap(\.self)
        return words.isEmpty ? nil : words.joined(separator: " · ")
    }

    /// The details the facts line does not already say: a home's whole address is one of them.
    public var detailsBelow: [Detail] { details.filter { $0.kind != .birthday } }

    /// What his pick names now: the source of the picture they show, `none` when they show none. Read off the party
    /// Life sent, never decided here.
    public var pictureInUse: String {
        pictures.first { $0.id == row.party.picture?.id }?.source ?? Self.noPicture
    }

    /// His pick that shows no picture (`PictureFrom`'s `none`).
    public static let noPicture = "none"

    /// How many matters are open with them, those Life left out included.
    public var openCount: Int { open.count + (more["open"] ?? 0) }

    /// Whether `now` left some open matters out, so All reads them all (`read_matters` of them).
    public var isOpenCut: Bool { (more["open"] ?? 0) > 0 }

    /// The open matters a page shows: three, or on All every one: `now`'s own, or, when it left some out, `all` once
    /// read (`now`'s until then).
    public func openShown(isAll: Bool, all: [MatterRow]?) -> [MatterRow] {
        guard isAll else { return Array(open.prefix(3)) }
        return isOpenCut ? all ?? open : open
    }

    /// How many of an organization's people, and of its domains, `now` had no room for (none read them on the phone).
    public var membersLeftOut: Int { more["people"] ?? 0 }
    public var domainsLeftOut: Int { more["domains"] ?? 0 }

    /// Their first name, as a page's labels say it ("Open with Camille").
    public var firstName: String { row.party.name.split(separator: " ").first.map(String.init) ?? row.party.name }

    /// A known part's title on the page: "About Camille", "What Camille is like", "Your history".
    public func title(of known: Known) -> String {
        switch known.part {
        case "page": "About \(firstName)"
        case "persona": "What \(firstName) is like"
        case "story": "Your history"
        case "evidence": "What Life noted"
        default: known.part.capitalized
        }
    }
}

extension PersonNow.Detail.Next {
    /// How old they are today: `age` is what they turn on `day`.
    fileprivate var ageNow: Int? { age.map { left == 0 ? $0 : $0 - 1 } }
}

extension PersonNow.Detail {
    /// The detail as a row says it: its value, then what it is ("14 March" over "Birthday · turns 34 in 12 days").
    public func shown(locale: Locale = .current) -> (value: String, what: String) {
        switch kind {
        case .birthday:
            let parts = text.split(separator: "-").compactMap { Int($0) }
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = .gmt
            let date =
                parts.count >= 2
                ? calendar.date(
                    from: DateComponents(year: 2000, month: parts[parts.count - 2], day: parts[parts.count - 1]))
                : nil
            let day = date?.formatted(Date.FormatStyle(locale: locale, timeZone: .gmt).day().month(.wide)) ?? text
            let when = next.map { next in
                let left = next.left == 0 ? "today" : "in \(next.left) day\(next.left == 1 ? "" : "s")"
                return next.age.map { "turns \($0) \(left)" } ?? left
            }
            return (day, ["Birthday", when].compactMap(\.self).joined(separator: " · "))
        case .home: return (text, "Home")
        case .work: return (text, "Work")
        case .family: return (text, "Family")
        case .handles, .unknown:
            // A handle reach had no room for is written "<app>: <handle>".
            guard let colon = text.range(of: ": ") else { return (text, "Handle") }
            return (String(text[colon.upperBound...]), String(text[..<colon.lowerBound]))
        }
    }

    /// A phone or an address he may copy: a handle.
    public var isCopied: Bool { kind == .handles }
}

/// A page of the `reach` part: every account from its offset on, as many as fit, and the next page's ref.
public struct ReachPage: Decodable, Sendable, Equatable, ParsedRead, NamesParties {
    public let reach: [PersonNow.Reach]
    public let next: String?
    public var parties: [Party] { [] }
}

/// A page of their newest exchanges with him (`latest`, `readLatest`): five a page by whole days, newest first, and the
/// day to page back from.
public struct LatestPage: Decodable, Sendable, Equatable, ParsedRead, NamesParties {
    /// One exchange in a chat or by mail, its lines his and theirs; or a conversation in person, its summary.
    public struct Item: Decodable, Sendable, Equatable, Identifiable {
        public struct Said: Decodable, Sendable, Equatable {
            public enum By: String, UnknownTolerant, Sendable {
                case him, them
                case unknown
            }
            public let by: By
            public let text: String
        }
        public let channel: String
        public let at: Date
        public let lines: [Said]?
        public let open: PersonNow.Reach.Account.Open?
        public let summary: String?
        public var id: String { channel + "@" + at.formatted(.iso8601) }
        /// A conversation in person.
        public var isHeard: Bool { channel == "voice" }
    }

    public let latest: [Item]
    public let nextBefore: String?

    public var parties: [Party] { [] }

    /// The page before this one: its part's ref with `before` (`<ref>/latest/before/<day>`).
    public func earlier(of subject: String) -> String? { nextBefore.map { "\(subject)/latest/before/\($0)" } }
}

extension PeopleList: NamesParties {
    public var parties: [Party] { people.map(\.party) }
}

extension PersonNow: NamesParties {
    public var parties: [Party] { [row.party] + open.flatMap(\.parties) + members.map(\.party) }
}
