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
/// His request, said up to 2.8 s.
private let request: [(String, TimeInterval, TimeInterval)] = [("Hey Life,", 0.1, 0.9), ("call the bank", 1.2, 2.8)]

@MainActor private final class World {
    var now = t0
    var asks = SpokenAsks()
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
    /// How long the paired computer takes to answer; past what the run waits, the phone has given up.
    var checkTakes: Duration = .zero
    var verdict = HeyLifeRun.Verdict(text: "Hey Life, call the bank", why: nil)
    var checks = 0
    var continuations: [Bool] = []
    /// Where the audio each check may hear ends.
    var checkedThrough: [Date] = []
    var enablesSpeculative = false
    var speculativeCheckedThrough: [Date] = []
    var speculativeCancellations = 0
    /// The paired computer's answers on where his request ends, one a question (none left: no answer), and the lines
    /// each question held.
    var requestEnds: [Int?] = []
    var requestEndReadings: [HeyLifeRequestEndReading?]?
    var spokenCancels: [UUID] = []
    var questions: [[String]] = []
    var holdsRequestEnd = false
    var quietFrom: Date?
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
                isQuiet: { [self] span in isQuiet || quietFrom.map { span.upperBound > $0 } == true },
                listen: { [self] in isListening = $0 },
                retained: { [self] _ in retained },
                frames: { [self] in voice.hear($0, start: $1).frames },
                followWords: { _, _, _, _ in /* No live words here. */ },
                requestEnd: { [self] in await requestEndAnswer($0) },
                verifiedWords: { [self] _, through, _, within, onSkip, verify in
                    if await MainActor.run(body: { checkTakes >= within }) {
                        onSkip("timeout")
                        return nil
                    }
                    await MainActor.run { checkedThrough.append(through) }
                    guard let text = await verify(Data(), t0, t0) else {
                        onSkip("server_empty")
                        return nil
                    }
                    return .init(text: text, audioStart: t0, audioEnd: t0.addingTimeInterval(3))
                },
                speculativeVerifiedWords: { [self] _, through, _, within, onSkip, verify in
                    guard await MainActor.run(body: { enablesSpeculative }) else { return nil }
                    if await MainActor.run(body: { checkTakes >= within }) {
                        onSkip("timeout")
                        return nil
                    }
                    await MainActor.run { speculativeCheckedThrough.append(through) }
                    let text = await withTaskCancellationHandler {
                        await verify(Data(), t0, t0)
                    } onCancel: {
                        Task { @MainActor [self] in speculativeCancellations += 1 }
                    }
                    guard let text else {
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
                speechEnded: { [self] wakeStart, end, request in
                    ended.append(end)
                    change { $0.speechEnded(wakeStart: wakeStart, at: end, request: request) }
                },
                spokenCancelled: { [self] ask in
                    spokenCancels.append(ask)
                    change { _ = $0.spokenCancelled(ask: ask) }
                },
                dismiss: { [self] ask, why in change { $0.dismiss(ask: ask, why: why) } },
                checking: { [self] ask, wait, end, reason in change { $0.checking(ask: ask, wait, end, reason) } },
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
    func change(_ edit: (inout SpokenAsks) -> Void) {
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

    /// The live words so far, each `(text, start, end)` in seconds, heard in the audio from the wake to `end`.
    func preview(_ words: [(String, TimeInterval, TimeInterval)], to end: TimeInterval) async {
        guard let ask = asks.shown?.id else { return }
        run.heardLiveWords(
            .init(
                ask: ask, words: words.map(\.0).joined(separator: " "),
                timed: words.map {
                    .init(text: $0.0, start: t0.addingTimeInterval($0.1), end: t0.addingTimeInterval($0.2))
                },
                audioStart: t0, audioEnd: t0.addingTimeInterval(end)))
        await settle()
    }

    /// He asks for 3 s from the wake, then talks to someone in the room for 3 s more, with no pause: two previews hold
    /// words after his request.
    func askThenTurnAway() async {
        wake()
        for start in 0..<6 { await page(at: Double(start), .init(repeating: loud, count: 10)) }
        await preview(request, to: 3)
        await preview(request + [("are you", 3.2, 3.8), ("coming", 3.9, 4.4)], to: 4.5)
        await preview(request + [("are you", 3.2, 3.8), ("coming", 3.9, 4.4), ("to dinner", 4.6, 5.8)], to: 6)
    }

    /// What the one line each finished wake logs says ended it.
    func endedBy() -> [String] { logged.filter { $0.event == "hey_life.turn_end" }.compactMap { $0.fields["by"] } }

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

    private func requestEndAnswer(_ lines: [String]) async -> HeyLifeRequestEndReading? {
        questions.append(lines)
        let answer: HeyLifeRequestEndReading?
        if var readings = requestEndReadings {
            answer = readings.isEmpty ? nil : readings.removeFirst()
            requestEndReadings = readings
        } else {
            let last = requestEnds.isEmpty ? nil : requestEnds.removeFirst()
            answer = last.map { .request(last: $0) }
        }
        if holdsRequestEnd { await withCheckedContinuation { held.append($0) } }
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
    @Test func explicitEndChecksOnlyThroughTheBoundary() async {
        let world = World()
        world.wake()
        await world.page(at: 0, .init(repeating: loud, count: 30))
        let end = t0.addingTimeInterval(3)
        world.run.finishListening(at: end)
        await world.settle()
        #expect(world.ended == [end])
        #expect(world.checkedThrough == [end])
        #expect(world.sent == ["Hey Life, call the bank"])
    }

    @Test func quietEndsHisRequestAndTheCheckedWordsGoByThemselves() async {
        let world = World()
        await world.askThenQuiet()
        #expect(world.ended == [t0.addingTimeInterval(3)])
        #expect(world.sent == ["Hey Life, call the bank"])
        #expect(world.continuations == [false])
        let sent = world.logged.first { $0.event == "hey_life.auto_sent" }
        #expect(sent?.fields["builtMs"] != nil)
        #expect(sent?.fields["askedMs"] != nil)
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

    /// The words on screen say a check only while one is in flight, whatever ends it.
    @Test(arguments: ["not_his", "request_failed"])
    func theCheckIsSaidOnlyWhileItRuns(why: String) async {
        let world = World()
        world.holdsCheck = true
        world.verdict = .init(text: nil, why: why)
        await world.askThenQuiet()
        #expect(world.asks.shown?.waitingOn == .confirming)
        await world.release()
        #expect(world.asks.shown?.waitingOn == .recording)
        #expect(world.sent.isEmpty)
    }

    /// A recording that never comes: 30 s past his last word, not three minutes, his words wait for his tap.
    @Test(arguments: [
        ("not_his", "Couldn’t confirm your voice."), ("packet_gap_120", "Some audio was dropped."),
    ])
    func wordsStopWaitingForTheRecordingWithTheChecksReason(why: String, line: String) async throws {
        let world = World()
        world.verdict = .init(text: nil, why: why)
        world.wake()
        await world.page(at: 0, .init(repeating: loud, count: 15))
        await world.page(at: 1.5, .init(repeating: loud, count: 15))
        await world.preview(request, to: 3)
        await world.page(at: 3, .init(repeating: silent, count: 20))
        #expect(world.asks.shown?.waitingOn == .recording)
        let end = try #require(world.ended.last)
        world.change { $0.advance(to: end.addingTimeInterval(SpokenAskState.recordingWaitLimit - 0.1)) }
        #expect(world.asks.shown?.waitingOn == .recording)
        world.change { $0.advance(to: end.addingTimeInterval(SpokenAskState.recordingWaitLimit)) }
        #expect(world.asks.shown?.waitingOn == .needsSend)
        #expect(world.asks.shown?.waitLine == line)
        #expect(world.asks.shown?.words == "Hey Life, call the bank")
        #expect(world.sent.isEmpty)
    }

    @Test func noHeyLifeInHisWordsClosesTheAskAtOnce() async {
        let world = World()
        world.verdict = .init(text: nil, why: "no_wake")
        await world.askThenQuiet()
        #expect(world.sent.isEmpty)
        #expect(world.reasons() == ["no_wake"])
        #expect(world.asks.shown == nil)
    }

    /// Talk that set off the detector: every pause checked all of it again, for minutes (29 Dec 2026).
    @Test func aFalseAlarmClosesWhileHeStillTalksAtTheSecondNo() async {
        let world = World()
        world.enablesSpeculative = true
        world.verdict = .init(text: nil, why: "no_wake")
        world.wake()
        let talkThenPause = [Double](repeating: loud, count: 10) + .init(repeating: silent, count: 6)
        await world.page(at: 0, talkThenPause)
        #expect(world.asks.shown?.phase == .listening)
        await world.page(at: 1.6, talkThenPause)
        #expect(world.asks.shown == nil)
        #expect(world.ended.count == 1)
        await world.page(at: 3.2, talkThenPause)
        #expect(world.checks == 2)
    }

    @Test func oneNoWhileHeTalksNeverClosesHisAsk() async {
        let world = World()
        world.enablesSpeculative = true
        world.verdict = .init(text: nil, why: "no_wake")
        world.wake()
        await world.page(at: 0, .init(repeating: loud, count: 10) + .init(repeating: silent, count: 6))
        world.verdict = .init(text: "Hey Life, call the bank", why: nil)
        await world.page(at: 1.6, .init(repeating: loud, count: 10) + .init(repeating: silent, count: 15))
        #expect(world.sent == ["Hey Life, call the bank"])
    }

    @Test func speakingOnSaysNoCheckAndTheNextQuietSaysItAgain() async {
        let world = World()
        world.holdsCheck = true
        await world.askThenQuiet()
        await world.page(at: 5, .init(repeating: loud, count: 10))
        #expect(world.asks.shown?.phase == .listening && world.asks.shown?.waitingOn == nil)
        await world.page(at: 6, .init(repeating: silent, count: 20))
        #expect(world.asks.shown?.waitingOn == .confirming)
        await world.release()
    }

    @Test func aYesSixSecondsLateStillGoesOnce() async {
        let world = World()
        world.checkTakes = .seconds(6)
        await world.askThenQuiet()
        #expect(world.sent.count == 1)
    }

    @Test func aNewWakeEndsTheOldWait() async {
        let world = World()
        world.holdsCheck = true
        await world.askThenQuiet()
        world.wake(at: 20)
        await world.release()
        #expect(world.sent.isEmpty)
        #expect(world.asks.shown?.phase == .listening)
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
        #expect((HeyLifeSpeechEnd.levels(of: soft, sampleRate: 16_000).max() ?? 1) < SpokenAskState.speechLevel)
        world.wake()
        await world.sound(at: 0, soft + .init(repeating: 0, count: 32_000))
        #expect(world.ended.count == 1)
        #expect(abs(try #require(world.ended.first).timeIntervalSince(t0) - Sound.speechSeconds) < 0.3)
    }

    // MARK: He turned to something else (`HeyLifeRequestEnd`)

    @Test func twoEqualAnswersCloseItWhereThatLineEndsAndOnlyThatIsChecked() async {
        let world = World()
        world.requestEnds = [1, 1]
        await world.askThenTurnAway()
        #expect(
            world.questions == [
                ["Hey Life, call the bank", "are you coming"],
                [
                    "Hey Life, call the bank", "are you coming", "to dinner",
                ],
            ])
        #expect(world.ended == [t0.addingTimeInterval(2.8)])
        #expect(world.checkedThrough == [t0.addingTimeInterval(2.8)])
        #expect(world.sent == ["Hey Life, call the bank"])
        #expect(world.endedBy() == ["over"])
        // The words shown are the request's, none of what came after.
        #expect(world.asks.shown?.words == "Hey Life, call the bank")
        // What he says next opens no follow-up.
        await world.page(at: 6, .init(repeating: loud, count: 20))
        #expect(world.asks.shown?.phase == .transcribing && world.asks.shown?.isContinuation == nil)
        #expect(world.ended.count == 1)
    }

    @Test func twoConsecutiveCancelledReadingsCancelLiveWithoutSendingWhileNoRequestNeverCutsMidSpeech() async {
        let world = World()
        world.requestEndReadings = [.cancelled, .cancelled]
        await world.askThenTurnAway()
        #expect(world.spokenCancels.count == 1)
        #expect(world.ended.isEmpty)
        #expect(world.sent.isEmpty)
        #expect(world.asks.shown?.phase == .ended(.spokenCancelled))

        // Mid-speech no_request never cuts listening; quiet still lets speech-end verification decide.
        let noReq = World()
        noReq.requestEndReadings = [.noRequest, .noRequest]
        await noReq.askThenTurnAway()
        #expect(noReq.spokenCancels.isEmpty)
        #expect(noReq.ended.isEmpty)
        #expect(noReq.asks.shown?.phase == .listening)
    }

    @Test(
        arguments: [
            [1], [1, 2], [2, 1], [1, nil], [nil, 1], [3, 3], [2, 3], [0, 0], [9, 9], [],
        ] as [[Int?]])
    func anythingButTheSameLineTwiceInARowClosesNothing(answers: [Int?]) async {
        let world = World()
        world.requestEnds = answers
        await world.askThenTurnAway()
        #expect(world.questions.count == 2)
        #expect(world.ended.isEmpty)
        #expect(world.asks.shown?.phase == .listening)
        // The quiet ends it all as if nothing had been asked.
        await world.page(at: 6, .init(repeating: silent, count: 20))
        #expect(world.ended == [t0.addingTimeInterval(6)])
        #expect(world.sent.count == 1)
    }

    @Test func aMissingAnswerBetweenTwoEqualOnesStartsTheCountOver() async {
        let world = World()
        world.requestEnds = [1, nil, 1]
        await world.askThenTurnAway()
        let talk = request + [("are you", 3.2, 3.8), ("coming", 3.9, 4.4), ("to dinner", 4.6, 5.8)]
        await world.preview(talk + [("tonight", 6.1, 6.6)], to: 7)
        #expect(world.questions.count == 3)
        #expect(world.ended.isEmpty)
        world.requestEnds = [1]
        await world.preview(talk + [("tonight", 6.1, 6.6), ("or not", 7.1, 7.6)], to: 8)
        #expect(world.ended == [t0.addingTimeInterval(2.8)])
    }

    @Test func aRewordedLongerOrShorterPreviewMovesNoBorder() async {
        let world = World()
        world.requestEnds = [1, 1]
        world.wake()
        await world.page(at: 0, .init(repeating: loud, count: 60))
        await world.preview(request, to: 3)
        await world.preview([("Hey Life,", 0.1, 0.9), ("caught the bank", 1.2, 2.8), ("are", 3.2, 3.8)], to: 4.5)
        // Said as more, shorter words, the request is still the first line; the last word moved, so the cut moves with it.
        await world.preview(
            [
                ("Hey", 0.1, 0.4), ("Life,", 0.5, 0.9), ("call", 1.2, 1.6), ("the", 1.7, 1.8), ("bank", 1.9, 2.7),
                ("are you coming", 3.1, 4.4), ("to dinner", 4.6, 5.8),
            ], to: 6)
        #expect(
            world.questions == [
                ["Hey Life, caught the bank", "are"], ["Hey Life, call the bank", "are you coming", "to dinner"],
            ])
        #expect(world.ended == [t0.addingTimeInterval(2.7)])
        // A shorter one that lost its first words: the same stretch is still the same line.
        let other = World()
        other.requestEnds = [2, 2]
        other.wake()
        await other.page(at: 0, .init(repeating: loud, count: 60))
        await other.preview([("Hey Life,", 0.1, 0.9)], to: 1)
        await other.preview(request, to: 3)
        await other.preview(request + [("are you", 3.2, 3.8)], to: 4.5)
        #expect(other.questions.last == ["Hey Life,", "call the bank", "are you"])
        #expect(other.ended.isEmpty)
        other.requestEnds = [1]
        await other.preview([("call the bank", 1.2, 2.8), ("are you coming", 3.2, 4.4)], to: 6)
        #expect(other.ended == [t0.addingTimeInterval(2.8)])
    }

    @Test func thePreviewWaitingForAnAnswerIsTheNewestAndTheSameWordsAreNotAskedAboutAgain() async {
        let world = World()
        world.holdsRequestEnd = true
        await world.askThenTurnAway()
        let talk = request + [("are you", 3.2, 3.8), ("coming", 3.9, 4.4), ("to dinner", 4.6, 5.8)]
        await world.preview(talk + [("tonight", 6.1, 6.6)], to: 7)
        #expect(world.questions.count == 1)
        await world.release()
        #expect(world.questions.count == 2)
        #expect(world.questions.last?.last == "tonight")
        await world.release()
        await world.preview(talk + [("tonight", 6.1, 6.6)], to: 8)
        #expect(world.questions.count == 2)
    }

    /// Two equal answers, the second held while `meanwhile` happens.
    private func heldAnswer(_ meanwhile: (World) async -> Void) async -> World {
        let world = World()
        world.requestEnds = [1, 1, 1]
        world.wake()
        await world.page(at: 0, .init(repeating: loud, count: 60))
        await world.preview(request, to: 3)
        await world.preview(request + [("are you", 3.2, 3.8)], to: 4.5)
        world.holdsRequestEnd = true
        await world.preview(request + [("are you", 3.2, 3.8), ("coming", 4.6, 5.8)], to: 6)
        #expect(world.questions.count == 2 && world.ended.isEmpty)
        await meanwhile(world)
        await world.release()
        return world
    }

    @Test func anAnswerAfterACancelANewWakeADictationOrAQuietRangeChangesNothing() async throws {
        let cancelled = await heldAnswer { world in
            world.change { asks in asks.shown.map { _ = asks.cancel(ask: $0.id) } }
        }
        #expect(cancelled.ended.isEmpty && cancelled.sent.isEmpty)
        let woken = await heldAnswer { $0.wake(at: 6.2) }
        #expect(woken.ended.isEmpty && woken.asks.shown?.phase == .listening)
        let dictated = await heldAnswer { $0.isDictating = true }
        #expect(dictated.ended.isEmpty)
        let covered = await heldAnswer { $0.quietFrom = t0.addingTimeInterval(5) }
        #expect(covered.ended.isEmpty)
        // Nothing in the way: that same answer closes it.
        let plain = await heldAnswer { #expect($0.sent.isEmpty) }
        #expect(plain.ended == [t0.addingTimeInterval(2.8)])
    }

    @Test func aSlowAnswerNeverDelaysTheQuietCutAndComesTooLateAfterIt() async {
        let world = await heldAnswer { world in
            await world.page(at: 6, .init(repeating: silent, count: 20))
            #expect(world.ended == [t0.addingTimeInterval(6)])
            #expect(world.sent.count == 1)
        }
        #expect(world.ended == [t0.addingTimeInterval(6)])
        // The quiet left the ask open for a follow-up, checked with the padding its recording keeps.
        #expect(world.checkedThrough == [t0.addingTimeInterval(7)])
        #expect(world.asks.shown?.acceptsContinuation == true)
    }

    @Test func anAnswerFromBeforeAQuietCutNeverCountsOnceHeSpeaksOn() async {
        let world = World()
        world.holdsCheck = true
        world.requestEnds = [1, 1]
        world.wake()
        await world.page(at: 0, .init(repeating: loud, count: 45))
        await world.preview(request, to: 3)
        await world.preview(request + [("and the", 3.2, 4.4)], to: 4.5)
        await world.page(at: 4.5, .init(repeating: silent, count: 20))
        await world.page(at: 6.5, .init(repeating: loud, count: 10))
        #expect(world.asks.shown?.phase == .listening)
        await world.preview(request + [("and the", 3.2, 4.4), ("notary too", 6.6, 7.4)], to: 7.5)
        #expect(world.questions.count == 2)
        await world.release()
    }

    @Test func aLineBeforeHisNewestHeyLifeIsNoEnd() async {
        let world = World()
        world.requestEnds = [1, 1]
        world.wake()
        await world.page(at: 0, .init(repeating: loud, count: 30))
        await world.preview(request, to: 3)
        world.wake(at: 4)
        await world.page(at: 4, .init(repeating: loud, count: 40))
        let second = request + [("Hey Life, dim the hall", 4.2, 6.4)]
        await world.preview(second, to: 6.5)
        await world.preview(second + [("and the kitchen", 6.7, 7.8)], to: 8)
        #expect(world.questions.count == 2)
        #expect(world.ended.isEmpty)
    }

    @Test func aFollowUpIsNeverAskedAbout() async {
        let world = World()
        await world.askThenQuiet()
        await world.page(at: 5, .init(repeating: loud, count: 30))
        #expect(world.asks.shown?.isContinuation == true)
        await world.preview([("and the notary", 5.1, 6)], to: 6)
        await world.preview([("and the notary", 5.1, 6), ("are you coming", 6.2, 7.5)], to: 8)
        #expect(world.questions.isEmpty)
    }

    @Test func aNewHeyLifeDuringTheCheckOfAClosedOneIsItsOwnAsk() async throws {
        let world = World()
        world.requestEnds = [1, 1]
        world.holdsCheck = true
        await world.askThenTurnAway()
        let first = try #require(world.asks.shown?.id)
        world.wake(at: 6.5)
        #expect(world.asks.asks.map(\.id).count == 2)
        #expect(world.asks.shown?.id != first)
        #expect(world.asks.shown?.phase == .listening)
        await world.release()
        #expect(world.sent.isEmpty)
        #expect(world.asks.asks.first?.phase == .transcribing)
    }

    @Test func listeningThatRunsOutIsLoggedAsTheLimit() async {
        let world = World()
        world.wake()
        await world.page(at: 0, .init(repeating: loud, count: 30))
        world.now = t0.addingTimeInterval(60)
        world.change { $0.advance(to: t0.addingTimeInterval(60)) }
        #expect(world.endedBy() == ["limit"])
        #expect(world.logged.allSatisfy { !$0.fields.values.contains { $0.contains("bank") } })
    }

    @Test func speculativeVerifyStartsAtHalfSecondQuietAndAdoptsAtFullQuiet() async {
        let world = World()
        world.enablesSpeculative = true
        world.wake()
        // 1.0 s loud + 0.6 s silent (total 1.6 s) -> speculative verify launches while still .listening.
        await world.page(at: 0, .init(repeating: loud, count: 10) + .init(repeating: silent, count: 6))
        #expect(world.asks.shown?.phase == .listening)
        #expect(world.sent.isEmpty)
        #expect(world.speculativeCheckedThrough == [t0.addingTimeInterval(1.6)])
        #expect(world.checks == 1)

        // Next page brings 0.8 s more pure silence (< 0.1) -> confirms 1.2 s quiet and adopts without re-checking.
        await world.page(at: 1.6, .init(repeating: silent, count: 8))
        #expect(world.sent == ["Hey Life, call the bank"])
        #expect(world.checks == 1)
        #expect(world.checkedThrough.isEmpty)
    }

    @Test func speculativeVerifyCancelsOnResumedSpeechWithZeroPrematureSend() async {
        let world = World()
        world.enablesSpeculative = true
        world.wake()
        await world.page(at: 0, .init(repeating: loud, count: 10) + .init(repeating: silent, count: 6))
        #expect(world.checks == 1)
        #expect(world.sent.isEmpty)

        // Speech resumes at 1.6 s -> cancels speculative result, never sends mid-sentence.
        await world.page(at: 1.6, .init(repeating: loud, count: 5))
        #expect(world.asks.shown?.phase == .listening)
        #expect(world.sent.isEmpty)

        // Full quiet later triggers a fresh check for the extended utterance.
        await world.page(at: 2.1, .init(repeating: silent, count: 15))
        #expect(world.sent == ["Hey Life, call the bank"])
        #expect(world.checks == 2)
    }

    @Test func speculativeVerifyRejectsAdoptionWhenSoftEnergyAppearsInPaddingWindow() async {
        let world = World()
        world.enablesSpeculative = true
        world.wake()
        await world.page(at: 0, .init(repeating: loud, count: 10) + .init(repeating: silent, count: 6))
        #expect(world.checks == 1)

        // Soft trailing frame (0.2 >= 0.1 ceiling, still below 0.5 speechLevel) in (1.6 ..< 2.0) forces full re-verify.
        await world.page(at: 1.6, [0.2] + .init(repeating: silent, count: 7))
        #expect(world.sent == ["Hey Life, call the bank"])
        #expect(world.checks == 2)
        #expect(world.checkedThrough == [t0.addingTimeInterval(2.0)])
    }

    @Test func speculativeVerifyAdoptsInSteadyNoisyRoomUsingPreThroughAmbientFloor() async {
        let world = World()
        world.enablesSpeculative = true
        world.wake()
        // Noisy room: 1.0 s loud, then 0.6 s of steady 0.14 ambient floor (below speechLevel 0.42).
        await world.page(at: 0, .init(repeating: loud, count: 10) + .init(repeating: 0.14, count: 6))
        #expect(world.checks == 1)

        // Post-through steady ambient hum (0.18 < min(0.14 * 1.8, 0.42 * 0.65) = 0.252) adopts with 0 extra checks.
        await world.page(at: 1.6, [0.18] + .init(repeating: 0.14, count: 7))
        #expect(world.sent == ["Hey Life, call the bank"])
        #expect(world.checks == 1)
    }

    @Test func cutWarmsRequestEndInParallelOnlyWhenPreviewCoversSpeechEnd() async throws {
        let world = World()
        world.requestEnds = [1]
        world.wake()
        let ask = try #require(world.asks.shown?.id)
        // Preview already covers speechEnd (t0 + 1.0) -> cut() warms requestEnd once in parallel.
        world.run.heardLiveWords(
            .init(
                ask: ask, words: "Hey Life, check my calendar",
                timed: [], audioStart: t0, audioEnd: t0.addingTimeInterval(1.2)))
        await world.page(at: 0, .init(repeating: loud, count: 10) + .init(repeating: silent, count: 14))
        #expect(world.questions.contains(["Hey Life, check my calendar"]))
    }

    @Test func speculativeVerifyBlocksAdoptionWhenQuietRangeStartsBeforeFullQuiet() async {
        let world = World()
        world.enablesSpeculative = true
        world.wake()
        await world.page(at: 0, .init(repeating: loud, count: 10) + .init(repeating: silent, count: 6))
        #expect(world.checks == 1)

        // Dictation opens before 1.2 s confirms -> blocks both adoption and fresh verification.
        world.isDictating = true
        await world.page(at: 1.6, .init(repeating: silent, count: 8))
        #expect(world.sent.isEmpty)
        #expect(world.checks == 1)
    }

    @Test func speculativeTimerAdoptsOnSilenceWatchdogWithZeroExtraServerCalls() async {
        let world = World()
        world.enablesSpeculative = true
        world.wake()
        // 1.0 s loud, then firmware VAD stops sending BLE pages.
        await world.page(at: 0, .init(repeating: loud, count: 10))
        #expect(world.checks == 0)

        // Advance virtual clock 0.6 s -> speculative timer fires while still .listening.
        await world.advance(0.6)
        #expect(world.asks.shown?.phase == .listening)
        #expect(world.checks == 1)
        #expect(world.sent.isEmpty)

        // Advance past silenceWatchdog (1.2 s quiet + 1.8 s cadence margin) -> adopts speculative result without re-checking.
        await world.advance(2.6)
        #expect(world.sent == ["Hey Life, call the bank"])
        #expect(world.checks == 1)
    }

    @Test func resumingSpeechAfterAdoptionCancelsInFlightSpeculativeVerify() async {
        let world = World()
        world.enablesSpeculative = true
        world.holdsCheck = true
        world.wake()
        // Start speculative verify at 0.6 s quiet (held on server).
        await world.page(at: 0, .init(repeating: loud, count: 10) + .init(repeating: silent, count: 6))
        #expect(world.checks == 1)

        // Full 1.2 s quiet adopts the still-in-flight speculative task -> .transcribing.
        await world.page(at: 1.6, .init(repeating: silent, count: 8))
        #expect(world.asks.shown?.phase == .transcribing)
        #expect(world.checks == 1)

        // User resumes speaking while adopted speculative task is still in flight -> cancels it and never sends.
        await world.page(at: 2.4, .init(repeating: loud, count: 4))
        #expect(world.asks.shown?.phase == .listening)
        await world.release()
        #expect(world.sent.isEmpty)
    }

    @Test func outOfOrderPageBeforeLastLoudNeverCrashesSpeculativeVerify() async {
        let world = World()
        world.enablesSpeculative = true
        world.wake(at: 5)
        await world.page(at: 5, .init(repeating: loud, count: 10))
        // Late out-of-order page ending before wake.start / lastLoud must not trap Range construction.
        await world.page(at: 1, .init(repeating: silent, count: 10))
        #expect(world.checks == 0)
        #expect(world.asks.shown?.phase == .listening)
    }

    @Test func newWakeOnSameAskImmediatelyCancelsInFlightSpeculativeVerify() async {
        let world = World()
        world.enablesSpeculative = true
        world.holdsCheck = true
        world.wake(at: 0)
        let firstAsk = world.asks.shown?.id
        await world.page(at: 0, .init(repeating: loud, count: 10) + .init(repeating: silent, count: 6))
        #expect(world.checks == 1)
        #expect(world.speculativeCancellations == 0)

        // Second wake joins the same ask before any new live audio page arrives -> cancels speculative task at once.
        world.wake(at: 3.0)
        await world.settle()
        #expect(world.asks.shown?.id == firstAsk)
        #expect(world.asks.shown?.wakes.count == 2)
        #expect(world.speculativeCancellations == 1)
        await world.release()
        #expect(world.sent.isEmpty)
    }

    @Test func speculativeVerifiedWordsLeavesListeningOpenSoResumedSpeechAppendsPackets() async {
        let live = HeyLifeLiveWords(every: .seconds(60))
        let ask = UUID()
        let wakeAt = Date(timeIntervalSince1970: 1_800_000_000)
        let oneSecond = Array(repeating: Data([0xF8, 0xFF, 0xFE]), count: 50)
        func feed(at second: TimeInterval, pageIndex: UInt64) {
            let received = wakeAt.addingTimeInterval(second)
            let stamped = received.addingTimeInterval(-1.0)
            live.observe(
                packets: oneSecond,
                deviceTimeMillis: Int64((stamped.timeIntervalSince1970 * 1000).rounded()),
                receivedAt: received,
                pageIndex: pageIndex)
        }
        live.follow(listening: ask, since: wakeAt, hear: { _, _, _, _ in .words("") }, words: { _ in })
        feed(at: 1, pageIndex: 870)
        feed(at: 2, pageIndex: 871)

        var verifyCalls = 0
        let spec = await live.speculativeVerifiedWords(
            ask: ask, through: wakeAt.addingTimeInterval(2), within: .seconds(5),
            verify: { _, _, _ in
                await MainActor.run { verifyCalls += 1 }
                return "Hey Life, call the bank"
            })
        #expect(spec?.text == "Hey Life, call the bank")
        #expect(spec?.audioEnd == wakeAt.addingTimeInterval(2))

        // Resumed speech arrives AFTER speculative verify: packets still append because isListening stayed true.
        feed(at: 3, pageIndex: 872)
        let full = await live.verifiedWords(
            ask: ask, through: wakeAt.addingTimeInterval(3), within: .seconds(5),
            verify: { _, _, _ in
                await MainActor.run { verifyCalls += 1 }
                return "Hey Life, call the bank"
            })
        #expect(full?.audioEnd == wakeAt.addingTimeInterval(3))
        #expect(verifyCalls == 2)
        live.reset()
    }
}
