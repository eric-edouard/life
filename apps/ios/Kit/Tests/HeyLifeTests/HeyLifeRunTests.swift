import AudioPipeline
import Foundation
import Glance
import LifeThreadState
import Testing
@testable import HeyLife

// One ask from wake to send, with the real reducer, made-up loudness, and time that moves only when a test moves it.

private let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)
private let loud = 0.8
private let silent = 0.0

@MainActor private final class World {
    var now = t0
    var asks = HeyLifeAsks()
    var isListening = false
    var isQuiet = false
    var isDictating = false
    var logged: [(event: String, fields: [String: String])] = []
    var sent: [String] = []
    var ended: [Date] = []
    var retained: [(start: Date, pcm: [Int16])] = []
    /// Loudness, as when Silero can't say; a test with real sound hears it.
    var voice = HeyLifeVoice(load: { throw CocoaError(.fileNoSuchFile) }, failed: { _ in /* As meant. */ })
    /// Holds the paired computer's answer until `release()`.
    var holdsCheck = false
    var verdict = HeyLifeRun.Verdict(text: "Hey Life, call the bank", why: nil)
    var checks = 0
    var continuations: [Bool] = []
    private var held: [CheckedContinuation<Void, Never>] = []
    private struct Sleeper {
        let until: Date
        let wake: CheckedContinuation<Void, any Error>
    }
    private var sleepers: [UUID: Sleeper] = [:]
    /// Its closures and this world hold each other: a test's world lives until the test process ends.
    private(set) lazy var run: HeyLifeRun = makeRun()

    private func makeRun() -> HeyLifeRun {
        HeyLifeRun(
            HeyLifeRun.Needs(
                now: { [self] in now },
                sleep: { [self] in try await sleep($0) },
                log: { [self] in logged.append(($0, $1)) },
                shown: { [self] in asks.shown },
                isDictating: { [self] in isDictating },
                isQuiet: { [self] _ in isQuiet },
                listen: { [self] in isListening = $0 },
                retained: { [self] _ in retained },
                frames: { [self] in voice.hear($0, start: $1).frames },
                followWords: { _, _, _, _ in /* No live words here. */ },
                verifiedWords: { ask, _, onSkip, verify in
                    guard let text = await verify(Data(), t0, t0) else {
                        onSkip("server_empty")
                        return nil
                    }
                    return .init(text: text, audioStart: t0, audioEnd: t0.addingTimeInterval(3))
                },
                verdict: { [self] _, _, _, isContinuation in await check(isContinuation) },
                heardLevel: { [self] level, at in
                    change { $0.heard(level: level, at: at, joinGap: 15) }
                },
                heardWords: { [self] preview in
                    change {
                        $0.heard(
                            words: preview.words, start: preview.audioStart, end: preview.audioEnd, ask: preview.ask)
                    }
                },
                speechEnded: { [self] wakeStart, end in
                    ended.append(end)
                    change { $0.speechEnded(wakeStart: wakeStart, at: end) }
                },
                dismissHeld: { [self] ask in change { $0.dismissHeld(ask: ask) } },
                send: { [self] words, ask, speechEnd in
                    var took = false
                    change {
                        took = $0.sentVerified(
                            ask: ask, words: words.text, speechEnd: speechEnd, audioStart: words.audioStart,
                            audioEnd: speechEnd)
                    }
                    if took { sent.append(words.text) }
                    return took
                }))
    }

    /// As the thread does: every change of the newest ask is followed.
    func change(_ edit: (inout HeyLifeAsks) -> Void) {
        let before = asks.shown
        edit(&asks)
        if asks.shown != before { run.follow(asks.shown) }
    }

    func wake(at offset: TimeInterval = 0) {
        let start = t0.addingTimeInterval(offset)
        change { $0.heard(.init(start: start, end: start.addingTimeInterval(1.5)), joinGap: 15) }
    }

    /// One live page of 100 ms frames.
    func page(at offset: TimeInterval, _ levels: [Double]) async {
        let start = t0.addingTimeInterval(offset)
        let end = start.addingTimeInterval(Double(levels.count) * HeyLifeSpeechEnd.frame)
        now = max(now, end)
        run.heardPage(
            level: levels.max() ?? 0, at: end, start: start, frames: levels,
            pcm: [Int16](repeating: 0, count: levels.count * PendantAudio.sampleRate / 10))
        await settle()
    }

    /// The pendant's sound from `offset` on, page by page as the wake detector hands them over.
    func sound(at offset: TimeInterval, _ pcm: [Int16]) async {
        let page = PendantAudio.sampleRate * 3 / 2
        for from in stride(from: 0, to: pcm.count, by: page) {
            let piece = Array(pcm[from..<min(from + page, pcm.count)])
            let start = t0.addingTimeInterval(offset + Double(from) / Double(PendantAudio.sampleRate))
            let end = start.addingTimeInterval(Double(piece.count) / Double(PendantAudio.sampleRate))
            now = max(now, end)
            let heard = voice.hear(piece, start: start)
            run.heardPage(level: heard.level, at: end, start: start, frames: heard.frames, pcm: piece)
            await settle()
        }
    }

    /// He asks for 3 s from the wake, then 2 s of quiet.
    func askThenQuiet() async {
        wake()
        await page(at: 0, .init(repeating: loud, count: 15))
        await page(at: 1.5, .init(repeating: loud, count: 15))
        await page(at: 3, .init(repeating: silent, count: 20))
    }

    func advance(_ seconds: TimeInterval) async {
        now = now.addingTimeInterval(seconds)
        for (id, sleeper) in sleepers where sleeper.until <= now {
            sleepers[id] = nil
            sleeper.wake.resume()
        }
        await settle()
    }

    func release() async {
        let waiting = held
        held = []
        for one in waiting { one.resume() }
        await settle()
    }

    func settle() async { for _ in 0..<200 { await Task.yield() } }

    func reasons() -> [String] {
        logged.filter { $0.event == "hey_life.auto_send_skipped" }.compactMap { $0.fields["why"] }
    }

    private func check(_ isContinuation: Bool) async -> HeyLifeRun.Verdict {
        checks += 1
        continuations.append(isContinuation)
        let answer = verdict
        if holdsCheck { await withCheckedContinuation { held.append($0) } }
        return answer
    }

    private func sleep(_ seconds: TimeInterval) async throws {
        let id = UUID()
        let until = now.addingTimeInterval(seconds)
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (wake: CheckedContinuation<Void, any Error>) in
                guard !Task.isCancelled else { return wake.resume(throwing: CancellationError()) }
                sleepers[id] = Sleeper(until: until, wake: wake)
            }
        } onCancel: {
            Task { @MainActor in self.wakeCancelled(id) }
        }
    }

    private func wakeCancelled(_ id: UUID) {
        sleepers.removeValue(forKey: id)?.wake.resume(throwing: CancellationError())
    }
}

@MainActor @Suite struct HeyLifeRunTests {
    @Test func quietEndsHisRequestAndTheCheckedWordsGoByThemselves() async {
        let world = World()
        await world.askThenQuiet()
        #expect(world.ended == [t0.addingTimeInterval(3)])
        #expect(world.sent == ["Hey Life, call the bank"])
        #expect(world.continuations == [false])
        #expect(world.logged.contains { $0.event == "hey_life.auto_sent" })
    }

    @Test func pagesThatStopComingStillEndIt() async {
        let world = World()
        world.wake()
        await world.page(at: 0, .init(repeating: loud, count: 30))
        #expect(world.ended.isEmpty)
        await world.advance(1.8)
        #expect(world.ended.isEmpty)
        await world.advance(1.3)
        #expect(world.ended == [t0.addingTimeInterval(3)])
        #expect(world.sent.count == 1)
    }

    @Test func speakingOnDuringTheCheckSendsNothing() async {
        let world = World()
        world.holdsCheck = true
        await world.askThenQuiet()
        #expect(world.asks.shown?.phase == .transcribing)
        await world.page(at: 5, .init(repeating: loud, count: 10))
        #expect(world.asks.shown?.phase == .listening)
        await world.release()
        #expect(world.sent.isEmpty)
    }

    @Test func oneLoudFrameAfterTheCutIsNotHimSpeakingOnButTwoAre() async {
        let world = World()
        world.holdsCheck = true
        await world.askThenQuiet()
        await world.page(at: 5, [loud] + .init(repeating: silent, count: 9))
        #expect(world.asks.shown?.phase == .transcribing)
        await world.page(at: 6, [loud, loud] + .init(repeating: silent, count: 8))
        #expect(world.asks.shown?.phase == .listening)
        await world.release()
    }

    @Test func cancellingDuringTheCheckSendsNothing() async throws {
        let world = World()
        world.holdsCheck = true
        await world.askThenQuiet()
        let ask = try #require(world.asks.shown?.id)
        world.run.cancelCheck()
        world.change { _ = $0.cancel(ask: ask) }
        await world.release()
        #expect(world.sent.isEmpty)
    }

    @Test func wordsHeldAsHisDictationClearTheAsk() async {
        let world = World()
        world.verdict = .init(text: nil, why: "held")
        await world.askThenQuiet()
        #expect(world.sent.isEmpty)
        #expect(world.reasons() == ["held"])
        #expect(world.asks.shown?.phase != .transcribing)
    }

    @Test func aRefusalKeepsTheAskAndSaysWhy() async {
        let world = World()
        world.verdict = .init(text: nil, why: "not_his")
        await world.askThenQuiet()
        #expect(world.sent.isEmpty)
        #expect(world.reasons() == ["not_his"])
        #expect(world.asks.shown?.phase == .transcribing)
    }

    @Test func aNewWakeIsHeardFromItsOwnStart() async {
        let world = World()
        world.wake()
        await world.page(at: 0, .init(repeating: loud, count: 30))
        world.wake(at: 3.2)
        await world.page(at: 3.2, .init(repeating: silent, count: 20))
        // His speech before the new wake no longer counts: that quiet ends nothing.
        #expect(world.ended.isEmpty)
        await world.page(at: 5.2, .init(repeating: loud, count: 20))
        await world.page(at: 7.2, .init(repeating: silent, count: 20))
        #expect(world.ended == [t0.addingTimeInterval(7.2)])
    }

    @Test func aFollowUpIsCheckedAsAContinuationOfWhatWasSent() async {
        let world = World()
        await world.askThenQuiet()
        #expect(world.sent.count == 1)
        await world.page(at: 5, .init(repeating: loud, count: 20))
        await world.page(at: 7, .init(repeating: silent, count: 20))
        #expect(world.ended == [t0.addingTimeInterval(3), t0.addingTimeInterval(7)])
        #expect(world.continuations == [false, true])
    }

    @Test func aPageHeCoveredWithADictationIsIgnored() async {
        let world = World()
        world.wake()
        world.isQuiet = true
        await world.page(at: 0, .init(repeating: loud, count: 30))
        await world.page(at: 3, .init(repeating: silent, count: 20))
        #expect(world.ended.isEmpty)
        #expect(world.checks == 0)
    }

    @Test func audioKeptBeforeThePhoneListenedCounts() async {
        let world = World()
        let tone = (0..<PendantAudio.sampleRate * 3).map { Int16($0.isMultiple(of: 2) ? 12_000 : -12_000) }
        world.retained = [
            (t0, tone),
            (t0.addingTimeInterval(3), .init(repeating: 0, count: PendantAudio.sampleRate * 2)),
        ]
        world.wake()
        await world.settle()
        #expect(world.ended == [t0.addingTimeInterval(3)])
    }

    @Test func eachWakesEndIsLoggedOnce() async {
        let world = World()
        await world.askThenQuiet()
        for second in 0..<20 { await world.page(at: 5 + Double(second), .init(repeating: silent, count: 10)) }
        world.change { $0.advance(to: t0.addingTimeInterval(60)) }
        await world.settle()
        #expect(world.logged.filter { $0.event == "hey_life.turn_end" }.count == 1)
        #expect(!world.isListening)
    }

    // 22 Dec 2026: the room was louder than the level that counted as speech, so his request never ended.
    @Test func aLoudRoomNeitherHoldsHisRequestOpenNorOpensItAgainButHisVoiceDoes() async throws {
        let world = World()
        world.voice = HeyLifeVoice { Issue.record($0) }
        world.holdsCheck = true
        let speech = try Sound.speech()
        world.wake()
        await world.sound(at: 0, Sound.over(speech, noise: 6))
        let end = try #require(world.ended.first)
        #expect(world.ended.count == 1)
        #expect(abs(end.timeIntervalSince(t0) - Sound.speechSeconds) < 0.3)
        // The noise went on for seconds after the end: still waiting for his words, not listening again.
        #expect(world.asks.shown?.phase == .transcribing)
        let resumed = Double(speech.count) / 16_000 + 6
        await world.sound(at: resumed, Sound.over(speech, noise: 3))
        #expect(world.ended.count == 2)
        #expect(world.sent.isEmpty, "he spoke on before the first check answered")
        await world.release()
        #expect(world.sent.count == 1)
    }

    @Test func audioKeptInALoudRoomIsHeardByItsVoiceToo() async throws {
        let world = World()
        world.voice = HeyLifeVoice { Issue.record($0) }
        world.retained = [(t0, Sound.over(try Sound.speech(), noise: 2))]
        world.wake()
        await world.settle()
        #expect(world.ended.count == 1)
    }

    @Test func speechSoftUnderTheOldLevelIsHeardToItsEnd() async throws {
        let world = World()
        world.voice = HeyLifeVoice { Issue.record($0) }
        let soft = try Sound.speech().map { $0 / 40 }
        #expect((HeyLifeSpeechEnd.levels(of: soft, sampleRate: 16_000).max() ?? 1) < HeyLifeState.speechLevel)
        world.wake()
        await world.sound(at: 0, soft + .init(repeating: 0, count: 32_000))
        #expect(world.ended.count == 1)
        #expect(abs(try #require(world.ended.first).timeIntervalSince(t0) - Sound.speechSeconds) < 0.3)
    }
}
