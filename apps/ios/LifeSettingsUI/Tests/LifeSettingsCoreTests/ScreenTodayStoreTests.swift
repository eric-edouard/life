import Foundation
import LifeSettingsCore
import LifeWire
import Testing

/// A made-up computer: what it read, whether it answers, and what it was asked.
@MainActor private final class MadeUpComputer {
    var today: ScreenToday?
    var forgets = true
    var refusal: String?
    var forgot: [(from: Date, to: Date)] = []
    var excluded: [String] = []
    let now: Date

    init() throws {
        now = try Date("2026-11-10T10:00:00Z", strategy: .iso8601)
        today = try ScreenToday.parsed(
            """
            {"apps":[{"app":"com.apple.mail","excludedAs":null,"name":"Mail"},{"app":"Diary","excludedAs":"Diary","name":"Diary"}],
             "count":3,"from":"2026-11-10T00:00:00.000Z","marks":[
             {"app":"com.apple.mail","appName":"Mail","at":"2026-11-10T09:50:00.000Z","title":"Keys for Saturday"},
             {"app":"com.apple.mail","appName":"Mail","at":"2026-11-10T09:20:00.000Z","title":"Ferry times"},
             {"app":"com.apple.mail","appName":"Mail","at":"2026-11-10T07:00:00.000Z","title":"Week 46"}]}
            """)
    }

    func store(at now: Date? = nil) -> ScreenTodayStore {
        let time = now ?? self.now
        return ScreenTodayStore(
            way: .init(
                read: { [self] in today },
                forget: { [self] from, to in
                    forgot.append((from, to))
                    return forgets
                },
                exclude: { [self] name, isExcluded in
                    excluded.append("\(isExcluded ? "exclude" : "read") \(name)")
                    return refusal
                }), now: { time })
    }
}

@MainActor @Test("screen-today-forget: a time shows what would go, and forgetting takes exactly that")
func forgetsWhatHeWasShown() async throws {
    let computer = try MadeUpComputer()
    let store = computer.store()
    await store.read()
    store.choose(.quarter)
    #expect(store.chosen.map(\.title) == ["Keys for Saturday"])
    store.choose(.hour)
    #expect(store.chosen.map(\.title) == ["Keys for Saturday", "Ferry times"])
    await store.forget()
    #expect(store.forgetting == .done && computer.forgot.count == 1)
    #expect(computer.forgot.first?.from == computer.now.addingTimeInterval(-3600))
    #expect(computer.forgot.first?.to == computer.now)
}

@MainActor @Test("screen-today-only-today: Today, and an hour just after midnight, never reach into yesterday")
func neverReachesYesterday() async throws {
    let computer = try MadeUpComputer()
    let store = computer.store()
    await store.read()
    store.choose(.today)
    #expect(store.start == computer.today?.from)
    let midnight = try #require(computer.today?.from)
    let late = computer.store(at: midnight.addingTimeInterval(600))
    await late.read()
    late.choose(.hour)
    #expect(late.start == midnight)
}

@MainActor @Test("screen-today-unsure: no answer keeps the marks, says so, and the same time goes again")
func unsureKeepsThem() async throws {
    let computer = try MadeUpComputer()
    let store = computer.store()
    await store.read()
    store.choose(.quarter)
    computer.forgets = false
    await store.forget()
    #expect(store.forgetting == .unsure && store.chosen.count == 1)
    computer.forgets = true
    await store.forget()
    #expect(store.forgetting == .done && computer.forgot.map(\.from) == [store.start, store.start])
    // Nothing chosen, or nothing there: nothing is asked.
    store.choose(.quarter)
    store.choose(.quarter)
    await store.forget()
    #expect(store.span == nil && computer.forgot.count == 2)
}

@MainActor @Test("screen-today-apps: an app is excluded by its name and read again by the entry that left it out")
func excludesAndReadsAgain() async throws {
    let computer = try MadeUpComputer()
    let store = computer.store()
    await store.read()
    for app in try #require(store.today?.apps) { await store.toggle(app) }
    await store.exclude("  Chess ")
    await store.exclude("  ")
    #expect(computer.excluded == ["exclude Mail", "read Diary", "exclude Chess"])
    computer.refusal = "Life couldn’t save this."
    await store.exclude("Chess")
    #expect(store.problem == "Life couldn’t save this." && store.saving == nil)
}

@MainActor @Test("screen-today-away: a computer that stops answering keeps the last day it gave")
func keepsTheLastDay() async throws {
    let computer = try MadeUpComputer()
    let store = computer.store()
    await store.read()
    computer.today = nil
    await store.read()
    #expect(store.isAway && store.today?.count == 3)
}

@Test("screen-today-strip: the strip opens a little before the first window, with three hours at most under it")
func stripPlacesTheDay() throws {
    let today = try ScreenToday.parsed(
        """
        {"apps":[],"count":1,"from":"2026-11-10T00:00:00.000Z",
         "marks":[{"app":"a","appName":"A","at":"2026-11-10T07:15:00.000Z","title":""}]}
        """)
    let now = try Date("2026-11-10T17:00:00Z", strategy: .iso8601)
    let strip = today.strip(now: now)
    #expect(strip.start == (try Date("2026-11-10T07:00:00Z", strategy: .iso8601)))
    #expect(strip.place(of: strip.start) == 0 && strip.place(of: now) == 1)
    #expect(strip.place(of: try Date("2026-11-10T12:00:00Z", strategy: .iso8601)) == 0.5)
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    #expect((1...3).contains(strip.hours(in: calendar).count))
    #expect(ScreenToday.windows(1) == "1 window" && ScreenToday.windows(1240) == "1,240 windows")
}
