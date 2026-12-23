import Foundation
import LifeOnboarding
import Testing

struct PastRangeTests {
    @Test func weeksReachBackToTheDay() throws {
        let now = try Date("2026-12-23T12:00:00Z", strategy: .iso8601)
        #expect(PastRange.weeks(since: "2026-09-23", now: now) == 14)
        #expect(PastRange.weeks(since: "2026-12-23", now: now) == 1)
        #expect(PastRange.weeks(since: "soon", now: now) == 0)
    }

    @Test func aChoiceIsShortEnoughForThreeAcross() {
        #expect(
            ["The last 3 months", "The last year", "Everything"].map(PastRange.short) == [
                "3 months", "1 year", "Everything",
            ])
    }

    @Test func readingSaysItsTimeAndItsPriceOnlyWhenBilled() {
        #expect(PastRange.words(hours: 0.4, usd: nil) == "Less than an hour of reading.")
        #expect(PastRange.words(hours: 1.2, usd: 0.3) == "About 1 hour of reading, less than $1.")
        #expect(PastRange.words(hours: 12, usd: 3.2) == "About 12 hours of reading, about $4.")
        #expect(PastRange.words(hours: 100, usd: 0) == "About 4 days of reading.")
    }
}
