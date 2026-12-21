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

@Test func hisSpeechEndsAtItsLastLoudFrameOnceTwoSecondsOfQuietFollow() throws {
    var end = HeyLifeSpeechEnd(after: t0.addingTimeInterval(1.5))
    // Greeting, then his ask from 1.5 s to 4.3 s, then quiet: 1.7 s of it is no end yet, 3.2 s is.
    let said = hear(&end, [allLoud, allLoud, page { $0 < 13 }, allQuiet, allQuiet])
    #expect(said.prefix(4).allSatisfy { $0 == nil })
    #expect(isNear(said[4], 4.3))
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
    #expect(end.heard(start: t0.addingTimeInterval(4.5), levels: allQuiet) == nil)
    return end
}

@Test func eachQuietFrameFromOneSecondAsksSmartTurnWhetherHisTurnIsComplete() {
    let end = hisAskThenQuiet()
    // Quiet from 0.3 s to 1.7 s on this page: only 1 s to 1.7 s ask.
    #expect(end.asks.count == 8)
    #expect(end.asks.first.map { isNear($0.at, 5.3) && isNear($0.speechEnd, 4.3) } == true)
    #expect(end.asks.allSatisfy { $0.quiet >= HeyLifeSpeechEnd.quickQuiet - 0.001 && $0.quiet < 2 })
}

@Test func smartTurnSayingCompleteEndsHisSpeechAfterOneSecondNotTwo() throws {
    var end = hisAskThenQuiet()
    let ask = try #require(end.asks.first)
    #expect(isNear(end.decided(ask, probability: 0.8), 4.3))
    #expect(end.endedBySmartTurn)
    // Said once: neither the model nor the quiet says it again; his next words re-arm after it.
    #expect(end.decided(ask, probability: 0.9) == nil)
    #expect(end.heard(start: t0.addingTimeInterval(6), levels: allQuiet) == nil)
    #expect(end.next.map { isNear($0.after, 4.3) } == true)
}

@Test func smartTurnUnsureLeavesHisSpeechToTheTwoSecondQuiet() throws {
    var end = hisAskThenQuiet()
    for ask in end.asks { #expect(end.decided(ask, probability: HeyLifeSpeechEnd.complete - 0.01) == nil) }
    #expect(isNear(end.heard(start: t0.addingTimeInterval(6), levels: allQuiet), 4.3))
    #expect(!end.endedBySmartTurn)
}

@Test func anAnswerAfterHeSpokeAgainEndsNothing() throws {
    var end = hisAskThenQuiet()
    let ask = try #require(end.asks.first)
    // He spoke on at 6.5 s before the model's answer came back.
    _ = end.heard(start: t0.addingTimeInterval(6), levels: page { $0 >= 5 })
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
