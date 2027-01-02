import Foundation

/// What Life read off his computer's screen today (`read_screen_words_today` on the phone, `computer-screen today` on the
/// computer): when, in which app and the window's title. Never a word it read.
public struct ScreenToday: Decodable, Sendable, Equatable, ParsedRead, NamesParties {
    /// A window he used, at the last time Life read it.
    public struct Mark: Decodable, Sendable, Equatable, Hashable {
        /// The app's own id: a bundle id on a Mac, a program's name on Windows.
        public let app: String
        public let appName: String
        public let at: Date
        public let title: String
    }

    /// An app Life read today, or one he excluded.
    public struct App: Decodable, Sendable, Equatable, Identifiable {
        public let app: String
        public let name: String
        /// The entry of his list that leaves it out; nil while Life reads it.
        public let excludedAs: String?
        public var id: String { app }
        public var isExcluded: Bool { excludedAs != nil }

        public init(app: String, name: String, excludedAs: String? = nil) {
            (self.app, self.name, self.excludedAs) = (app, name, excludedAs)
        }
    }

    /// How far back he forgets.
    public enum Span: CaseIterable, Sendable {
        case quarter, hour, today

        public var words: String {
            switch self {
            case .quarter: "Last 15 min"
            case .hour: "Last hour"
            case .today: "Today"
            }
        }

        public var nothingWords: String {
            switch self {
            case .quarter: "Life read nothing in the last 15 minutes."
            case .hour: "Life read nothing in the last hour."
            case .today: "Life read nothing today."
            }
        }

        private var seconds: TimeInterval? {
            switch self {
            case .quarter: 15 * 60
            case .hour: 60 * 60
            case .today: nil
            }
        }

        /// Where it starts: never before today, whose windows are the only ones he is shown.
        func start(of day: Date, now: Date) -> Date {
            seconds.map { max(day, now.addingTimeInterval(-$0)) } ?? day
        }
    }

    public var apps: [App]
    public var count: Int
    /// When his day began.
    public var from: Date
    /// Newest first.
    public var marks: [Mark]

    public var parties: [Party] { [] }

    public func start(of span: Span, now: Date) -> Date { span.start(of: from, now: now) }
    public func marks(since start: Date) -> [Mark] { marks.filter { $0.at >= start } }

    /// The stretch of his day the strip draws: from a little before the first window, and never less than an hour.
    public func strip(now: Date) -> ScreenStrip {
        let first = marks.map(\.at).min() ?? now
        let start = max(from, min(first.addingTimeInterval(-15 * 60), now.addingTimeInterval(-60 * 60)))
        return ScreenStrip(start: min(start, now.addingTimeInterval(-60)), now: now)
    }

    public static func windows(_ count: Int) -> String {
        count == 1 ? "1 window" : "\(count.formatted(.number.locale(Locale(identifier: "en_US")))) windows"
    }
}

/// Where each instant stands on the strip, from 0 at its start to 1 now.
public struct ScreenStrip: Sendable, Equatable {
    public let start, now: Date

    public func place(of date: Date) -> Double {
        min(1, max(0, date.timeIntervalSince(start) / now.timeIntervalSince(start)))
    }

    /// The whole hours written under it: three at most, and none under "Now".
    public func hours(in calendar: Calendar = .current) -> [Date] {
        var all: [Date] = []
        var next = calendar.nextDate(after: start, matching: DateComponents(minute: 0), matchingPolicy: .nextTime)
        while let hour = next, hour < now {
            all.append(hour)
            next = calendar.date(byAdding: .hour, value: 1, to: hour)
        }
        let shown = all.filter { place(of: $0) > 0.04 && place(of: $0) < 0.86 }
        let step = max(1, Int((Double(shown.count) / 3).rounded(.up)))
        return shown.enumerated().filter { $0.offset % step == 0 }.map(\.element)
    }
}
