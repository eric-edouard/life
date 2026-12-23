import Foundation

extension PersonNow {
    /// What a person's page shows under the last days, drawn by Life from their months (`memory/pages/person-portrait-pass.ts`):
    /// one picture, what they are like with him, and their years. A part this app can't read is absent, and loses no other.
    public struct Portrait: Decodable, Sendable, Equatable {
        public struct Picture: Decodable, Sendable, Equatable {
            public let title: String
            public let caption: String
            private let html: String

            /// The drawing, its words native above it; nil when it breaks a visual's own limits.
            public var visual: LifeBlock.Visual? {
                LifeBlock.Visual.validated(html: html, fallback: "The picture isn’t showing right now.")
            }
        }

        public struct About: Decodable, Sendable, Equatable {
            public struct Line: Decodable, Sendable, Equatable {
                public let title: String
                public let text: String
            }
            /// Words they really wrote.
            public struct Quote: Decodable, Sendable, Equatable {
                public let text: String
                private let by: String
                private let at: Top.Day
                private let year: Substring

                private enum Key: String, CodingKey { case text, by, at }

                public init(from decoder: any Decoder) throws {
                    let container = try decoder.container(keyedBy: Key.self)
                    text = try container.decode(String.self, forKey: .text)
                    by = try container.decode(String.self, forKey: .by)
                    at = try container.decode(Top.Day.self, forKey: .at)
                    year = try container.decode(String.self, forKey: .at).prefix(4)
                }

                /// Who wrote it and when: "Ana, 8 Jun 2024".
                public func source(locale: Locale = .current) -> String {
                    "\(by), \(at.short(locale: locale)) \(year)"
                }
            }
            public let title: String
            public let lines: [Line]
            public let quote: Quote?
        }

        /// A year, or a run of quiet ones, in a sentence or two.
        public struct Year: Decodable, Sendable, Equatable {
            public let from: Int
            public let to: Int
            public let text: String

            /// "2024", or "2019–2021".
            public var label: String { from == to ? "\(from)" : "\(from)–\(to)" }
        }

        public let picture: Picture?
        public let about: About?
        /// Newest first.
        public let years: [Year]
        /// The same for every portrait that took a shown one's place; another once one was hidden in between.
        let shownSince: String

        private enum Key: String, CodingKey { case picture, about, years, shownSince }

        public init(from decoder: any Decoder) throws {
            let container = try decoder.container(keyedBy: Key.self)
            shownSince = try container.decode(String.self, forKey: .shownSince)
            picture = try container.decodeIfPresent(Extra<Picture>.self, forKey: .picture)?.value
            about = try container.decodeIfPresent(Extra<About>.self, forKey: .about)?.value
            years = try container.decodeIfPresent(Extra<[Year]>.self, forKey: .years)?.value ?? []
        }
    }

    /// The days they were in touch over a portrait's year or years, counted by code: "61 days"; nil when none was counted.
    public func daysInTouch(in year: Portrait.Year) -> String? {
        let days = (exchangeCounts?.daysByYear ?? []).filter { year.from <= $0.year && $0.year <= year.to }
            .reduce(0) { $0 + $1.days }
        return days == 0 ? nil : days == 1 ? "1 day" : "\(days) days"
    }
}

/// The portrait one opening of a page shows: the one it opened with, so nothing drawn meanwhile moves what he reads. It
/// goes for good once Life hides it, whatever comes next.
public struct PortraitOpening: Sendable {
    private var shown: PersonNow.Portrait?
    private var hasOpened = false

    public init() {}

    /// What to draw while Life serves `served`.
    public func showing(_ served: PersonNow.Portrait?) -> PersonNow.Portrait? {
        guard hasOpened else { return served }
        return served?.shownSince == shown?.shownSince ? shown : nil
    }

    /// Takes each read in, the first one deciding.
    public mutating func take(_ served: PersonNow.Portrait?) {
        shown = showing(served)
        hasOpened = true
    }
}
