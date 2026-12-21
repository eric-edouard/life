import Foundation
import Glance
import Testing

// His speech after a made-up wake, heard as 1.5 s live pages of fifteen 100 ms frames each.

private let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)
private let loud = 0.8
private let quiet = 0.05

/// A page starting `at` seconds after `t0`: loud frames where `isLoud` says, quiet elsewhere.
private func page(_ at: TimeInterval, frames: Int = 15, isLoud: (Int) -> Bool) -> (Date, [Double]) {
    (t0.addingTimeInterval(at), (0..<frames).map { isLoud($0) ? loud : quiet })
}

@Test func hisSpeechEndsAtItsLastLoudFrameOnceASecondOfQuietFollows() throws {
    // The wake fired at 1.5 s; he asks from 1.5 s to 4.3 s, then stops.
    var end = HeyLifeSpeechEnd(after: t0.addingTimeInterval(1.5))
    for (start, levels) in [page(0) { _ in true }, page(1.5) { _ in true }, page(3) { $0 < 13 }] {
        #expect(end.heard(start: start, levels: levels) == nil, "0.2 s of quiet is no end")
    }
    let (start, levels) = page(4.5) { _ in false }
    let heard = end.heard(start: start, levels: levels)
    let ended = try #require(heard)
    #expect(abs(ended.timeIntervalSince(t0.addingTimeInterval(4.3))) < 0.001)
    // Said once.
    #expect(end.heard(start: t0.addingTimeInterval(6), levels: Array(repeating: quiet, count: 15)) == nil)
}

@Test func aPauseUnderASecondOrTheGreetingAloneNeverEndsHisSpeech() {
    var end = HeyLifeSpeechEnd(after: t0.addingTimeInterval(1.5))
    // Only the greeting is loud, then quiet: no speech after the wake yet, so nothing to end.
    #expect(end.heard(start: t0, levels: page(0) { _ in true }.1) == nil)
    #expect(end.heard(start: t0.addingTimeInterval(1.5), levels: page(1.5) { _ in false }.1) == nil)
    // He asks, pausing 0.9 s mid-page, and goes on: no end.
    #expect(end.heard(start: t0.addingTimeInterval(3), levels: page(3) { $0 < 3 || $0 > 11 }.1) == nil)
    #expect(abs((end.lastLoud ?? t0).timeIntervalSince(t0.addingTimeInterval(4.5))) < 0.001)
}

@Test func aDroppedPageCountsAsHisSpeechGoingOn() throws {
    var end = HeyLifeSpeechEnd(after: t0)
    #expect(end.heard(start: t0, levels: page(0) { $0 < 14 }.1) == nil)
    // The page from 1.5 s never came (the detector was busy): the next quiet page proves only its own 1.5 s.
    let heard = end.heard(start: t0.addingTimeInterval(3), levels: page(3) { _ in false }.1)
    let ended = try #require(heard)
    #expect(ended == t0.addingTimeInterval(3))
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
