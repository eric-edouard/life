import CaptureTypes
import Foundation
import Testing

@testable import Upload

private let start = Date(timeIntervalSince1970: 1_750_000_000)

@Suite struct CatchUpProgressTests {
    private func held(pages: UInt64?, minutes: Int?, phone: Int = 0) -> NotOnTheMac {
        NotOnTheMac(
            pendantPages: pages, pendantDuration: minutes.map { .seconds($0 * 60) }, phoneDuration: .seconds(phone),
            isPhoneUnknown: false)
    }

    /// Observes `left` seconds every `every` seconds from `start`, for `count` readings.
    private func draining(from left: Double, by step: Double, every: TimeInterval, count: Int) -> CatchUpProgress {
        var progress = CatchUpProgress()
        for i in 0..<count { progress.observe(left - step * Double(i), at: start + every * Double(i)) }
        return progress
    }

    @Test func anUnmeasuredAmountIsIndeterminate() {
        #expect(held(pages: nil, minutes: nil).seconds == nil, "the pendant has not reported")
        #expect(held(pages: 900, minutes: nil).seconds == nil, "pages known, not yet measured")
        #expect(held(pages: 0, minutes: nil, phone: 30).seconds == 30, "nothing on the pendant is a known zero")
        #expect(held(pages: 900, minutes: 12, phone: 30).seconds == 750)
        #expect(held(pages: 900, minutes: 12, phone: 30).pendantSeconds == 720)
        var progress = CatchUpProgress()
        progress.observe(nil, at: start)
        #expect(progress.fraction == nil && progress.baseline == nil)
        #expect(progress.timeLeft(now: start) == nil)
    }

    @Test func theBaselineIsTheFirstKnownAmount() {
        var progress = CatchUpProgress()
        progress.observe(nil, at: start)
        progress.observe(1_000, at: start + 10)
        progress.observe(nil, at: start + 20)
        progress.observe(750, at: start + 30)
        #expect(progress.baseline == 1_000)
        #expect(progress.fraction == 0.25)
        // More recorded meanwhile never moves the bar below empty.
        progress.observe(1_200, at: start + 40)
        #expect(progress.baseline == 1_000 && progress.fraction == 0)
    }

    @Test func noTimeBeforeEnoughSignal() {
        let progress = draining(from: 3_600, by: 100, every: 10, count: 5)
        #expect(progress.fraction != nil)
        #expect(progress.timeLeft(now: start + 40) == nil, "40 s of pace is too little")
    }

    @Test func aSteadyPaceGivesTheTimeLeft() throws {
        // 10 s of audio drained every 10 s: left / 1 per second.
        let progress = draining(from: 3_600, by: 10, every: 10, count: 13)
        let left = try #require(progress.timeLeft(now: start + 120))
        #expect(left == .seconds(3_480))
    }

    @Test func thePaceIsReadOverTheRecentWindow() throws {
        // Fast for ten minutes, then four times slower: the estimate follows the slower pace.
        var progress = CatchUpProgress()
        var left = 20_000.0
        for i in 0...60 {
            progress.observe(left, at: start + Double(i) * 10)
            left -= 40
        }
        for i in 61...120 {
            left -= 10
            progress.observe(left, at: start + Double(i) * 10)
        }
        let estimate = try #require(progress.timeLeft(now: start + 1_200))
        #expect(estimate == .seconds(left))
    }

    @Test func aStallHidesTheTime() {
        var progress = draining(from: 3_600, by: 10, every: 10, count: 13)
        #expect(progress.timeLeft(now: start + 120) != nil)
        // Nothing moves for two minutes: the same amount again and again.
        for i in 13...25 { progress.observe(3_480, at: start + Double(i) * 10) }
        #expect(progress.timeLeft(now: start + 250) == nil)
        // It moves again.
        progress.observe(3_470, at: start + 260)
        #expect(progress.timeLeft(now: start + 260) != nil)
    }

    @Test func noNonsenseAtEitherEnd() {
        // Almost done: under a minute is not shown as "0 min".
        #expect(draining(from: 130, by: 10, every: 10, count: 13).timeLeft(now: start + 120) == nil)
        // A crawl that would take days is no estimate.
        #expect(draining(from: 500_000, by: 1, every: 10, count: 13).timeLeft(now: start + 120) == nil)
    }

    @Test func fractionIsBounded() {
        #expect(CatchUpProgress.fraction(from: 100, left: 25) == 0.75)
        #expect(CatchUpProgress.fraction(from: 100, left: 200) == 0)
        #expect(CatchUpProgress.fraction(from: 0, left: 0) == 1)
    }
}
