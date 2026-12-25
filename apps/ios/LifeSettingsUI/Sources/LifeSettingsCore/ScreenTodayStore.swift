import Foundation
import LifeWire
import Observation

/// Today on his computer's screen, one level under "Remember the screen": what Life read, the time he chooses to forget,
/// and the apps he excludes. The Mac's panel and the phone's page draw the same one.
@preconcurrency @MainActor @Observable
public final class ScreenTodayStore {
    /// Where forgetting stands. `unsure`: nothing said whether they are gone, and asking again is safe.
    public enum Forgetting: Equatable, Sendable { case idle, running, unsure, done }

    /// How his computer is reached: the helper on the computer itself, Life's connector on the phone.
    public struct Way {
        let read: @MainActor () async -> ScreenToday?
        let forget: @MainActor (_ from: Date, _ to: Date) async -> Bool
        /// Leaves an app out (true, by its name) or reads it again (false, by the entry that left it out); why it couldn't.
        let exclude: @MainActor (_ name: String, _ isExcluded: Bool) async -> String?

        @preconcurrency public init(
            read: @escaping @MainActor () async -> ScreenToday?,
            forget: @escaping @MainActor (_ from: Date, _ to: Date) async -> Bool,
            exclude: @escaping @MainActor (_ name: String, _ isExcluded: Bool) async -> String?
        ) {
            (self.read, self.forget, self.exclude) = (read, forget, exclude)
        }
    }

    public private(set) var today: ScreenToday?
    /// His computer didn't answer the last read.
    public private(set) var isAway = false
    /// When it was read: where the strip ends.
    public private(set) var time: Date
    public private(set) var span: ScreenToday.Span?
    /// Where what he forgets starts: fixed at his choice, so nothing slips out of it while he reads the list.
    public private(set) var start: Date?
    public private(set) var forgetting = Forgetting.idle
    /// The app being saved, by its id, and why the last one couldn't be.
    public private(set) var saving: String?
    public private(set) var problem: String?

    private let way: Way
    private let now: @MainActor () -> Date

    /// `today`: what is already held, shown while the first read runs.
    @preconcurrency public init(way: Way, today: ScreenToday? = nil, now: @escaping @MainActor () -> Date = { .now }) {
        (self.way, self.today, self.now) = (way, today, now)
        time = now()
    }

    /// What would go, newest first.
    public var chosen: [ScreenToday.Mark] {
        guard let today, let start else { return [] }
        return today.marks(since: start)
    }

    public func read() async {
        let fresh = await way.read()
        isAway = fresh == nil
        // What he is about to forget stays as he sees it until Life has said how it went.
        if let fresh, forgetting != .running { (today, time) = (fresh, now()) }
    }

    /// A time, or the same one again to put the marks back.
    public func choose(_ picked: ScreenToday.Span) {
        guard forgetting != .running, let today else { return }
        let isSame = span == picked && forgetting != .done
        forgetting = .idle
        span = isSame ? nil : picked
        start = isSame ? nil : today.start(of: picked, now: now())
    }

    public func forget() async {
        guard forgetting != .running, let start, !chosen.isEmpty else { return }
        forgetting = .running
        let isGone = await way.forget(start, now())
        forgetting = isGone ? .done : .unsure
        guard isGone else { return }
        if var left = today {
            left.marks.removeAll { $0.at >= start }
            left.count = left.marks.count
            today = left
        }
        await read()
    }

    /// Excludes an app Life reads, or reads an excluded one again.
    public func toggle(_ app: ScreenToday.App) async {
        await save(app.excludedAs ?? app.name, isExcluded: !app.isExcluded, id: app.id)
    }

    /// Excludes an app by the name he typed.
    public func exclude(_ name: String) async {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return }
        await save(name, isExcluded: true, id: name)
    }

    private func save(_ name: String, isExcluded: Bool, id: String) async {
        guard saving == nil else { return }
        saving = id
        problem = await way.exclude(name, isExcluded)
        await read()
        saving = nil
    }
}
