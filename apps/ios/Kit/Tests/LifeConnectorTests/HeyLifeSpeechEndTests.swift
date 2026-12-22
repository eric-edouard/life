import Foundation
import Glance
import Testing

// His speech after a made-up wake, heard as 1.5 s live pages of fifteen 100 ms frames each. The wake fires at 1.5 s.

private let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)
private let loud = 0.8
private let quiet = 0.05

/// The levels of a page: loud frames where `isLoud` says, quiet elsewhere.
private func page(frames: Int = 15, isLoud: (Int) -> Bool) -> [Double] {
    (0..<frames).map { isLoud($0) ? loud : quiet }
}

/// Feeds pages starting at `0, 1.5, 3, …` s; returns what each said.
private func hear(_ end: inout HeyLifeSpeechEnd, _ pages: [[Double]], from: TimeInterval = 0) -> [Date?] {
    pages.enumerated().map { index, levels in
        end.heard(start: t0.addingTimeInterval(from + Double(index) * 1.5), levels: levels)
    }
}

private func isNear(_ date: Date?, _ seconds: TimeInterval) -> Bool {
    date.map { abs($0.timeIntervalSince(t0.addingTimeInterval(seconds))) < 0.001 } ?? false
}

private let allLoud = page { _ in true }
private let allQuiet = page { _ in false }

@Test func hisSpeechEndsAtItsLastLoudFrameOnceQuietFollows() throws {
    var end = HeyLifeSpeechEnd(after: t0.addingTimeInterval(1.5))
    // Greeting, then his ask from 1.5 s to 4.3 s, then quiet: 1.5 s of it is no end yet, 1.6 s is.
    let said = hear(&end, [allLoud, allLoud, page { $0 < 13 }])
    #expect(said.allSatisfy { $0 == nil })
    #expect(end.heard(start: t0.addingTimeInterval(4.5), levels: page(frames: 13) { _ in false }) == nil)
    #expect(isNear(end.heard(start: t0.addingTimeInterval(5.8), levels: page(frames: 1) { _ in false }), 4.3))
    // Said once.
    #expect(end.heard(start: t0.addingTimeInterval(7.5), levels: allQuiet) == nil)
}

@Test func aThinkingPauseUnderTwoSecondsThenMoreWordsNeverEndsHisAsk() {
    var end = HeyLifeSpeechEnd(after: t0.addingTimeInterval(1.5))
    // "remind me to…" to 3.5 s, a 1.8 s pause, "…call the bank" from 5.3 s on.
    let said = hear(&end, [allLoud, allLoud, page { $0 < 5 }, page { $0 >= 8 }, allLoud])
    #expect(said.allSatisfy { $0 == nil })
    #expect(isNear(end.lastLoud, 7.5))
}

@Test func aBareGreetingThenABreathNeverEndsHisAsk() {
    var end = HeyLifeSpeechEnd(after: t0.addingTimeInterval(1.5))
    // The greeting's page, then a breath (0.3 s loud) as he thinks, then quiet: under `spoken` of speech, no ask yet.
    let said = hear(&end, [allLoud, page { $0 < 3 }, allQuiet, allQuiet, allQuiet])
    #expect(said.allSatisfy { $0 == nil })
    #expect(end.loudFor < HeyLifeSpeechEnd.spoken)
}

@Test func aRoomThatNeverGoesQuietNeverEndsHisAsk() {
    var end = HeyLifeSpeechEnd(after: t0.addingTimeInterval(1.5))
    // Loud everywhere, with gaps no longer than a second: the old path (Life's join gap, the pause rules) decides.
    let said = hear(&end, [allLoud] + Array(repeating: page { $0 % 10 < 5 }, count: 20))
    #expect(said.allSatisfy { $0 == nil })
}

@Test func aPausePastTwoSecondsThenMoreWordsEndsAgainFromTheFirstEnd() throws {
    var end = HeyLifeSpeechEnd(after: t0.addingTimeInterval(1.5))
    // "remind me to" to 3.5 s, 2.5 s of quiet: the first end.
    let first = hear(&end, [allLoud, allLoud, page { $0 < 5 }, allQuiet])
    #expect(isNear(first[3], 3.5))
    // He speaks on from 6 s to 7 s ("call the bank"), then stops: re-armed, the next end is heard from the first.
    var next = try #require(end.next)
    #expect(next.after == end.ended)
    let second = hear(&next, [page { $0 < 10 }, allQuiet], from: 6)
    #expect(second[0] == nil, "half a second of quiet")
    #expect(isNear(second[1], 7))
}

@Test func aPageOutOfOrderNeverMovesHisSpeechBack() throws {
    var end = HeyLifeSpeechEnd(after: t0)
    #expect(end.heard(start: t0, levels: allLoud) == nil)
    #expect(end.heard(start: t0.addingTimeInterval(1.5), levels: page { $0 < 10 }) == nil)
    // An older page arriving late: its speech is earlier than what was heard, and the quiet it ends with counts nothing.
    #expect(end.heard(start: t0, levels: page { $0 < 2 }) == nil)
    #expect(isNear(end.lastLoud, 2.5))
    #expect(isNear(end.heard(start: t0.addingTimeInterval(3), levels: allQuiet), 2.5))
}

@Test func aDroppedPageCountsAsHisSpeechGoingOn() throws {
    var end = HeyLifeSpeechEnd(after: t0)
    #expect(end.heard(start: t0, levels: page { $0 < 14 }) == nil)
    // The page from 1.5 s never came (the detector was busy): only the quiet pages after it prove the quiet.
    #expect(end.heard(start: t0.addingTimeInterval(3), levels: allQuiet) == nil)
    #expect(isNear(end.heard(start: t0.addingTimeInterval(4.5), levels: allQuiet), 3))
}

@Test func aPageDroppedBeforeHeSpokeStillHoldsHisLastLoudInstantBack() throws {
    var end = HeyLifeSpeechEnd(after: t0)
    // Quiet, then a gap: the page from 1.5 s missing when the one from 3 s comes. Nothing loud yet.
    #expect(end.heard(start: t0, levels: allQuiet) == nil)
    #expect(end.heard(start: t0.addingTimeInterval(3), levels: allQuiet) == nil)
    #expect(end.lastLoud == nil)
    // A page out of order says he spoke at 1.5 s to 1.7 s; what else the gap held is unknown, so his speech may have
    // gone on to its end.
    #expect(end.heard(start: t0.addingTimeInterval(1.5), levels: page { $0 < 2 }) == nil)
    #expect(isNear(end.lastLoud, 3), "never before the gap's end")
}

@Test func aPageHeardTwiceCountsOnce() {
    var end = HeyLifeSpeechEnd(after: t0)
    let breath = page { $0 < 3 }
    #expect(end.heard(start: t0, levels: breath) == nil)
    #expect(end.heard(start: t0, levels: breath) == nil)
    #expect(abs(end.loudFor - 0.3) < 0.001)
}

@Test func levelsAreOnePerFrameFromTheSamples() {
    let sampleRate = 16_000
    let speech = [Int16](repeating: 8_000, count: 1_600)
    let silence = [Int16](repeating: 0, count: 1_600)
    let levels = HeyLifeSpeechEnd.levels(of: speech + silence + Array(speech.prefix(800)), sampleRate: sampleRate)
    #expect(levels.count == 3)
    #expect(levels[0] >= HeyLifeState.speechLevel)
    #expect(levels[1] == 0)
    #expect(levels[2] == levels[0])
}

// Smart Turn's quick end: his ask from 1.5 s to 4.3 s, then quiet; the asks start at 1 s of quiet (5.3 s).

private func hisAskThenQuiet() -> HeyLifeSpeechEnd {
    var end = HeyLifeSpeechEnd(after: t0.addingTimeInterval(1.5))
    _ = hear(&end, [allLoud, allLoud, page { $0 < 13 }])
    // 1.5 s of quiet (4.3..5.8 s): under the 1.6 s plain cut, so Smart Turn still gets 1.0..1.5 s asks.
    #expect(end.heard(start: t0.addingTimeInterval(4.5), levels: page(frames: 13) { _ in false }) == nil)
    return end
}

@Test func eachQuietFrameFromOneSecondAsksSmartTurnWhetherHisTurnIsComplete() {
    let end = hisAskThenQuiet()
    // Quiet from 0.3 s to 1.5 s on this page: only 1.0 s to 1.5 s ask.
    #expect(end.asks.count == 6)
    #expect(end.asks.first.map { isNear($0.at, 5.3) && isNear($0.speechEnd, 4.3) } == true)
    #expect(
        end.asks.allSatisfy {
            $0.quiet >= HeyLifeSpeechEnd.quickQuiet - 0.001 && $0.quiet < HeyLifeSpeechEnd.quiet
        })
}

@Test func smartTurnSayingCompleteEndsHisSpeechAfterOneSecondNotPlainQuiet() throws {
    var end = hisAskThenQuiet()
    let ask = try #require(end.asks.first)
    #expect(isNear(end.decided(ask, probability: 0.8), 4.3))
    #expect(end.endedBySmartTurn)
    // Said once: neither the model nor the quiet says it again; his next words re-arm after it.
    #expect(end.decided(ask, probability: 0.9) == nil)
    #expect(end.heard(start: t0.addingTimeInterval(5.8), levels: allQuiet) == nil)
    #expect(end.next.map { isNear($0.after, 4.3) } == true)
}

@Test func smartTurnUnsureLeavesHisSpeechToThePlainQuiet() throws {
    var end = hisAskThenQuiet()
    for ask in end.asks { #expect(end.decided(ask, probability: HeyLifeSpeechEnd.complete - 0.01) == nil) }
    #expect(isNear(end.heard(start: t0.addingTimeInterval(5.8), levels: allQuiet), 4.3))
    #expect(!end.endedBySmartTurn)
}

@Test func anAnswerAfterHeSpokeAgainEndsNothing() throws {
    var end = hisAskThenQuiet()
    let ask = try #require(end.asks.first)
    // He spoke on at 6.3 s before the model's answer came back.
    _ = end.heard(start: t0.addingTimeInterval(5.8), levels: page { $0 >= 5 })
    #expect(end.decided(ask, probability: 0.99) == nil)
    #expect(end.ended == nil)
}

@Test func aPauseUnderOneSecondOrABareGreetingAsksNothing() {
    var end = HeyLifeSpeechEnd(after: t0.addingTimeInterval(1.5))
    // "remind me to…" to 3.5 s, then 0.9 s of quiet, then more words.
    _ = hear(&end, [allLoud, allLoud, page { $0 < 5 || $0 >= 14 }])
    #expect(end.asks.isEmpty)
    var greeting = HeyLifeSpeechEnd(after: t0.addingTimeInterval(1.5))
    _ = hear(&greeting, [allLoud, page { $0 < 3 }, allQuiet])
    #expect(greeting.asks.isEmpty)
}

@Test func greetingThenOnePointTwoSecondPauseThenQuestionGivesOneCut() throws {
    // Wake spans 0..1.5 s; greeting fills 0..1.2 s, 1.2 s pause (1.2..2.4 s), then question 2.4..4.0 s.
    var end = HeyLifeSpeechEnd(after: t0, quickAfter: t0.addingTimeInterval(1.5))
    #expect(end.heard(start: t0, levels: page { $0 < 12 }) == nil)
    #expect(end.loudFor >= HeyLifeSpeechEnd.spoken)
    #expect(end.quickLoudFor == 0)
    // Quiet from 1.2..2.4 s crosses 1.0 s quiet, but loud time after wake.end is under 0.5 s: no Smart Turn asks and no cut.
    #expect(end.heard(start: t0.addingTimeInterval(1.5), levels: page { $0 >= 9 }) == nil)
    #expect(end.asks.isEmpty)
    #expect(end.ended == nil)
    // Question continues 3.0..4.3 s, then quiet 4.3..5.8 s (1.5 s quiet < 1.6 s): Smart Turn asks!
    #expect(end.heard(start: t0.addingTimeInterval(3.0), levels: page { $0 < 13 }) == nil)
    #expect(end.heard(start: t0.addingTimeInterval(4.5), levels: page(frames: 13) { _ in false }) == nil)
    let firstAsk = try #require(end.asks.first)
    #expect(isNear(firstAsk.at, 5.3) && isNear(firstAsk.speechEnd, 4.3))
    #expect(isNear(end.decided(firstAsk, probability: 0.85), 4.3))
    #expect(end.endedBySmartTurn)
}

@Test func greetingThenThreeSecondPauseCutsAtTwoSecondsThenRearmsForQuestion() throws {
    // Greeting fills 0..1.5 s, then 3.0 s pause (1.5..4.5 s), then question 4.5..6.2 s.
    var end = HeyLifeSpeechEnd(after: t0, quickAfter: t0.addingTimeInterval(1.5))
    #expect(end.heard(start: t0, levels: allLoud) == nil)
    // First 1.5 s of quiet after wake.end: loud time after wake.end is 0 (< 0.5 s), so never apply the 1 s early cut.
    #expect(end.heard(start: t0.addingTimeInterval(1.5), levels: allQuiet) == nil)
    #expect(end.asks.isEmpty)
    // Next quiet page reaches 2 s quiet: plain 2 s rule cuts the greeting at 1.5 s.
    #expect(isNear(end.heard(start: t0.addingTimeInterval(3.0), levels: allQuiet), 1.5))
    #expect(!end.endedBySmartTurn)
    // Re-armed from the last cut (1.5 s): both plain and Smart Turn floors count from 1.5 s.
    var next = try #require(end.next)
    #expect(isNear(next.after, 1.5))
    #expect(isNear(next.quickAfter, 1.5))
    #expect(next.heard(start: t0.addingTimeInterval(4.5), levels: allLoud) == nil)
    #expect(next.heard(start: t0.addingTimeInterval(6.0), levels: page { $0 < 2 }) == nil)
    let ask = try #require(next.asks.first)
    #expect(isNear(ask.at, 7.2) && isNear(ask.speechEnd, 6.2))
    #expect(isNear(next.decided(ask, probability: 0.9), 6.2))
    #expect(next.endedBySmartTurn)
}

@Test func shortQuestionEnding340msAfterWakeEndCutsAtTwoSecondsThenRearmsForFollowUp() throws {
    // Wake spans 0..1.5 s; whole short question runs 0.5..1.84 s (340 ms past wake.end, total 1.34 s < 1.5 s).
    var end = HeyLifeSpeechEnd(after: t0, quickAfter: t0.addingTimeInterval(1.5))
    // Seeded triggering chunk (0..1.5 s) + short tail page ending 340 ms after wake.end (0.34 s duration on 4 frames).
    #expect(end.heard(start: t0, levels: page { $0 >= 5 }) == nil)
    #expect(end.heard(start: t0.addingTimeInterval(1.5), levels: page(frames: 4) { _ in true }, duration: 0.34) == nil)
    #expect(end.loudFor >= HeyLifeSpeechEnd.spoken)
    #expect(end.quickLoudFor < HeyLifeSpeechEnd.spoken)
    // 1.16 s of quiet (1.84..3.0 s): still under 0.5 s loud after wake.end, so zero Smart Turn asks and no early cut.
    #expect(
        end.heard(start: t0.addingTimeInterval(1.84), levels: page(frames: 12) { _ in false }, duration: 1.16) == nil)
    #expect(end.asks.isEmpty)
    #expect(end.ended == nil)
    // Next quiet page (3.0..4.5 s) crosses 2.0 s of quiet since 1.84 s: plain 2 s cut fires at 1.84 s.
    #expect(isNear(end.heard(start: t0.addingTimeInterval(3.0), levels: allQuiet), 1.84))
    #expect(!end.endedBySmartTurn)
    // Later follow-up (5.0..6.2 s): re-arms from 1.84 s and allows Smart Turn once 0.5 s loud follows.
    var followUp = try #require(end.next)
    #expect(isNear(followUp.after, 1.84))
    #expect(followUp.heard(start: t0.addingTimeInterval(4.5), levels: page { $0 >= 5 }) == nil)
    #expect(followUp.heard(start: t0.addingTimeInterval(6.0), levels: page { $0 < 2 }) == nil)
    let followAsk = try #require(followUp.asks.first)
    #expect(isNear(followAsk.at, 7.2) && isNear(followAsk.speechEnd, 6.2))
    #expect(isNear(followUp.decided(followAsk, probability: 0.8), 6.2))
}

@Test func veryShortSpeechMostlyInsideWakeIntervalAndBareGreetingCutAtTwoSecondsNeverOne() {
    // 1. Speech mostly inside detector interval: 0.4..1.6 s (only 0.1 s after wake.end).
    var short = HeyLifeSpeechEnd(after: t0, quickAfter: t0.addingTimeInterval(1.5))
    #expect(short.heard(start: t0, levels: page { $0 >= 4 }) == nil)
    #expect(short.heard(start: t0.addingTimeInterval(1.5), levels: page { $0 < 1 }) == nil)
    #expect(short.asks.isEmpty, "0.1 s after wake.end never asks Smart Turn")
    #expect(isNear(short.heard(start: t0.addingTimeInterval(3.0), levels: allQuiet), 1.6))
    #expect(!short.endedBySmartTurn)

    // 2. Bare greeting alone inside [0..1.2 s]: produces a 1.6 s cut (never 1 s), never a Smart Turn ask.
    var bare = HeyLifeSpeechEnd(after: t0, quickAfter: t0.addingTimeInterval(1.5))
    #expect(bare.heard(start: t0, levels: page { $0 < 12 }) == nil)
    #expect(bare.heard(start: t0.addingTimeInterval(1.5), levels: page(frames: 12) { _ in false }) == nil)
    #expect(bare.asks.isEmpty)
    #expect(isNear(bare.heard(start: t0.addingTimeInterval(2.7), levels: allQuiet), 1.2))
    #expect(!bare.endedBySmartTurn)
}

@Test func seededTailAndOverlappingLivePagesDeduplicateWithoutDoubleCounting() throws {
    // Seeded merged chunk covers [0.0..3.0 s] with 0.3 s loud after wake.end (1.5..1.8 s), under 0.5 s floor.
    var end = HeyLifeSpeechEnd(after: t0, quickAfter: t0.addingTimeInterval(1.5))
    let seededLevels = (0..<30).map { $0 < 18 ? loud : quiet }
    #expect(end.heard(start: t0, levels: seededLevels) == nil)
    #expect(abs(end.quickLoudFor - 0.3) < 0.001)
    #expect(end.asks.isEmpty)
    // Duplicate live page [1.5..3.0 s] arriving concurrently must NOT double-count 0.3 s into 0.6 s.
    #expect(end.heard(start: t0.addingTimeInterval(1.5), levels: page { $0 < 3 }) == nil)
    #expect(abs(end.quickLoudFor - 0.3) < 0.001)
    #expect(end.asks.isEmpty)
    // Partially overlapping live page [2.5..4.0 s] with 0.5 s loud at 3.0..3.5 s counts only the uncovered suffix.
    let partial = (0..<15).map { (5..<10).contains($0) ? loud : quiet }
    #expect(end.heard(start: t0.addingTimeInterval(2.5), levels: partial) == nil)
    #expect(abs(end.quickLoudFor - 0.8) < 0.001)
    #expect(isNear(end.lastLoud, 3.5))

    // Packet-trimmed partial chunk [0.08..1.50 s] (1.42 s duration) must not swallow the first frame of [1.50..3.00 s].
    var trimmed = HeyLifeSpeechEnd(after: t0, quickAfter: t0.addingTimeInterval(1.5))
    #expect(
        trimmed.heard(start: t0.addingTimeInterval(0.08), levels: Array(repeating: loud, count: 15), duration: 1.42)
            == nil)
    #expect(trimmed.heard(start: t0.addingTimeInterval(1.50), levels: page { $0 < 5 }) == nil)
    #expect(abs(trimmed.quickLoudFor - 0.5) < 0.001)
    #expect(!trimmed.asks.isEmpty)
}

@Test func staleVerdictsAndMissingModelFallBackCleanlyToTwoSecondQuiet() throws {
    // 1. Stale verdict below quickLoudFor floor is refused even if constructed directly.
    var underFloor = HeyLifeSpeechEnd(after: t0, quickAfter: t0.addingTimeInterval(1.5))
    #expect(underFloor.heard(start: t0, levels: allLoud) == nil)
    #expect(underFloor.heard(start: t0.addingTimeInterval(1.5), levels: page { $0 < 3 }) == nil)
    let fakeAsk = HeyLifeSpeechEnd.Ask(
        at: t0.addingTimeInterval(2.8), quiet: 1.0, speechEnd: t0.addingTimeInterval(1.8))
    #expect(underFloor.decided(fakeAsk, probability: 0.99) == nil)
    #expect(underFloor.ended == nil)

    // 2. Missing model (no verdict applied): asks are emitted from 1.0..1.5 s, then plain 1.6 s quiet ends cleanly.
    var missing = HeyLifeSpeechEnd(after: t0, quickAfter: t0.addingTimeInterval(1.5))
    #expect(missing.heard(start: t0, levels: allLoud) == nil)
    #expect(missing.heard(start: t0.addingTimeInterval(1.5), levels: allLoud) == nil)
    #expect(missing.heard(start: t0.addingTimeInterval(3.0), levels: page { $0 < 13 }) == nil)
    #expect(missing.heard(start: t0.addingTimeInterval(4.5), levels: page(frames: 13) { _ in false }) == nil)
    #expect(!missing.asks.isEmpty)
    // Model missing/failed: decided() never called; next quiet page ends via 1.6 s fallback.
    #expect(isNear(missing.heard(start: t0.addingTimeInterval(5.8), levels: allQuiet), 4.3))
    #expect(!missing.endedBySmartTurn)

    // 3. Stale verdict after re-arm (`next`) never ends the re-armed turn.
    var first = hisAskThenQuiet()
    let staleAsk = try #require(first.asks.first)
    #expect(isNear(first.decided(staleAsk, probability: 0.9), 4.3))
    var rearmed = try #require(first.next)
    #expect(rearmed.decided(staleAsk, probability: 0.99) == nil)
    #expect(rearmed.ended == nil)
}

@Test func silenceElapsedEndsWhenPendantStopsSendingPages() {
    var end = HeyLifeSpeechEnd(after: t0, quickAfter: t0.addingTimeInterval(1.5))
    #expect(end.heard(start: t0, levels: allLoud) == nil)
    #expect(end.heard(start: t0.addingTimeInterval(1.5), levels: allLoud) == nil)
    // Pendant firmware VAD stops streaming pages at t=3.0 s.
    #expect(end.silenceElapsed(to: t0.addingTimeInterval(4.0)) == nil)
    #expect(isNear(end.silenceElapsed(to: t0.addingTimeInterval(4.6)), 3.0))
    #expect(!end.endedBySmartTurn)
    // Calling again after already ended returns nil.
    #expect(end.silenceElapsed(to: t0.addingTimeInterval(6.0)) == nil)
}
