import Foundation
import Glance
import Testing

private let wakeStart = Date(timeIntervalSince1970: 1_760_000_000)

private func makeAsk(
    wake: Date = wakeStart,
    phase: SpokenAskState.Phase = .listening,
    sent: String? = nil,
    sendHeld: String? = nil,
    isContinuation: Bool? = nil
) -> SpokenAskState {
    var ask = SpokenAskState(
        wakes: [SpokenAskState.Wake(start: wake, end: wake.addingTimeInterval(1))],
        phase: phase,
        joinsUntil: wake.addingTimeInterval(10)
    )
    ask.sent = sent
    ask.sendHeld = sendHeld
    ask.isContinuation = isContinuation
    return ask
}

@Test func allCueKindsMatchExpectedBundleFilenames() {
    #expect(HeyLifeCueRouter.Kind.wake.filename == "hey-life-wake.caf")
    #expect(HeyLifeCueRouter.Kind.sent.filename == "hey-life-sent.caf")
    #expect(HeyLifeCueRouter.Kind.answered.filename == "hey-life-answered.caf")
    #expect(HeyLifeCueRouter.Kind.failure.filename == "hey-life-failure.caf")
    #expect(HeyLifeCueRouter.Kind.allCases.count == 4)
}

@Test func happyPathPlaysWakeSentAndAnsweredOnceEachOffMainThread() {
    var router = HeyLifeCueRouter()
    let away = HeyLifeCueRouter.Context(isOnMainThread: false)

    // Initial wake plays once; repeated level/listening updates do not replay.
    let listening = makeAsk(phase: .listening)
    #expect(router.follow(listening, context: away) == .sound(.wake))
    #expect(router.follow(listening, context: away) == .silent)

    // Unsent transcribing plays nothing.
    #expect(router.follow(makeAsk(phase: .transcribing), context: away) == .silent)

    // Local tap/verified send plays `.sent` once; host `.answering` does not duplicate `.sent`.
    #expect(router.follow(makeAsk(phase: .transcribing, sent: "Remind me at 5"), context: away) == .sound(.sent))
    #expect(router.follow(makeAsk(phase: .answering(entry: 42, step: "Checking")), context: away) == .silent)

    // Answer plays `.answered` once.
    #expect(router.follow(makeAsk(phase: .answered(entry: 42, firstLine: "Done.")), context: away) == .sound(.answered))
    #expect(router.follow(makeAsk(phase: .answered(entry: 42, firstLine: "Done.")), context: away) == .silent)
}

@Test func continuationWakeDoesNotPlayWakeCue() {
    var router = HeyLifeCueRouter()
    let continuation = makeAsk(phase: .listening, isContinuation: true)
    #expect(router.follow(continuation, context: .init(isOnMainThread: false)) == .silent)
}

@Test func mainThreadUsesHapticsOnlyAndNeverPlaysAudio() {
    var router = HeyLifeCueRouter()
    let main = HeyLifeCueRouter.Context(isOnMainThread: true)

    #expect(router.follow(makeAsk(phase: .listening), context: main) == .haptic(.light))
    #expect(router.follow(makeAsk(phase: .answering(entry: 7, step: nil)), context: main) == .haptic(.light))
    // Answered haptic is owned by ThreadView (`answersBegun`).
    #expect(router.follow(makeAsk(phase: .answered(entry: 7, firstLine: "OK")), context: main) == .silent)

    // Phone-local definitive failure on main thread gets `.error` haptic (no audio).
    let failed = makeAsk(wake: wakeStart.addingTimeInterval(30), phase: .ended(.noNews))
    #expect(router.follow(failed, context: main) == .haptic(.error))

    // Local send failure (`sent != nil`) already triggers `ThreadView.asksFailed` haptic.
    let sendFailed = makeAsk(
        wake: wakeStart.addingTimeInterval(60), phase: .transcribing, sent: "Test", sendHeld: "Couldn't send")
    #expect(router.follow(sendFailed, context: main) == .silent)
}

@Test func meaningfulDefinitiveFailuresPlayFailureCueOffMainThread() {
    let away = HeyLifeCueRouter.Context(isOnMainThread: false)
    let cases: [SpokenAskState] = [
        makeAsk(wake: wakeStart.addingTimeInterval(10), phase: .ended(.transcriptionOff)),
        makeAsk(wake: wakeStart.addingTimeInterval(20), phase: .ended(.noNews)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(30),
            phase: .entryEnded(
                entry: 10, line: "Your words didn't come through. Say it again.", canContinue: false)
        ),
        makeAsk(
            wake: wakeStart.addingTimeInterval(40),
            phase: .entryEnded(entry: 11, line: "Life couldn't answer right now.", canContinue: true)
        ),
        makeAsk(
            wake: wakeStart.addingTimeInterval(50),
            phase: .transcribing,
            sent: "Book dinner",
            sendHeld: "Couldn't send"
        ),
    ]

    for ask in cases {
        var router = HeyLifeCueRouter()
        #expect(router.follow(ask, context: away) == .sound(.failure))
        #expect(router.follow(ask, context: away) == .silent)
    }
}

@Test func stoppedGuestRefusedAndTemporaryFailuresNeverPlayFailureCue() {
    let away = HeyLifeCueRouter.Context(isOnMainThread: false)
    let silentCases: [SpokenAskState] = [
        // Temporary phone-local delays
        makeAsk(wake: wakeStart.addingTimeInterval(1), phase: .ended(.pendantDropped)),
        makeAsk(wake: wakeStart.addingTimeInterval(2), phase: .ended(.liveLost)),
        makeAsk(wake: wakeStart.addingTimeInterval(3), phase: .ended(.offline)),
        makeAsk(wake: wakeStart.addingTimeInterval(4), phase: .ended(.macNotAnswering)),
        makeAsk(wake: wakeStart.addingTimeInterval(5), phase: .ended(.uploadFailed)),
        // Refused wake
        makeAsk(wake: wakeStart.addingTimeInterval(6), phase: .ended(.wakeRefused)),
        // Local send held by offline or user stop
        makeAsk(
            wake: wakeStart.addingTimeInterval(7), phase: .transcribing, sent: "Hi",
            sendHeld: "Waiting for a connection"),
        makeAsk(wake: wakeStart.addingTimeInterval(8), phase: .transcribing, sent: "Hi", sendHeld: "Stopped"),
        makeAsk(wake: wakeStart.addingTimeInterval(9), phase: .transcribing, sent: "Hi", sendHeld: "You stopped this."),
        // Server-ended stopped
        makeAsk(
            wake: wakeStart.addingTimeInterval(10),
            phase: .entryEnded(entry: 1, line: "You stopped this.", canContinue: false)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(11), phase: .entryEnded(entry: 2, line: "Stopped", canContinue: false)),
        // Guest / voice refusal / bystander / non-request / too old
        makeAsk(
            wake: wakeStart.addingTimeInterval(12),
            phase: .entryEnded(
                entry: 3, line: "That wasn't your voice, so Life did nothing.", canContinue: false)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(13),
            phase: .entryEnded(
                entry: 4, line: "Life didn’t recognize your voice. Say “Hey Life” to try again.", canContinue: false)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(14),
            phase: .entryEnded(
                entry: 5, line: "Life didn’t recognize your voice. Say “Hey Life” to try again.",
                canContinue: false)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(15),
            phase: .entryEnded(
                entry: 6,
                line:
                    "Life doesn’t know your voice yet. Teach it in Life’s setup on your computer, or in Settings › Pendant › Voices and words › Voice recognition on iPhone.",
                canContinue: false)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(15.3),
            phase: .entryEnded(
                entry: 61, line: "Life didn’t know your voice yet, so it did nothing.", canContinue: false)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(15.6),
            phase: .entryEnded(
                entry: 62, line: "Life couldn’t check your voice. Say “Hey Life” to try again.", canContinue: false)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(16),
            phase: .entryEnded(
                entry: 7,
                line:
                    "Someone else was talking when you pressed. Say it again if you meant Life.",
                canContinue: false)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(17),
            phase: .entryEnded(
                entry: 8, line: "Life wasn't sure that was for it. Say it again.", canContinue: false)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(18),
            phase: .entryEnded(entry: 9, line: "Life didn't hear “Hey Life”, so it did nothing.", canContinue: false)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(19),
            phase: .entryEnded(
                entry: 10, line: "That request was too old. Say it again if you still want it.", canContinue: false)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(20),
            phase: .entryEnded(
                entry: 11,
                line:
                    "Life couldn't tell what you said before the press. Say it again.",
                canContinue: false)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(21),
            phase: .ended(.spokenCancelled)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(22),
            phase: .entryEnded(entry: 12, line: HeyLifePresentation.spokenCancelledLine, canContinue: false)),
        makeAsk(
            wake: wakeStart.addingTimeInterval(23),
            phase: .entryEnded(entry: 13, line: HeyLifePresentation.spokenNoRequestLine, canContinue: false)),
    ]

    for ask in silentCases {
        var router = HeyLifeCueRouter()
        #expect(router.follow(ask, context: away) == .silent)
    }
}

@Test func fallbackNotificationNeverRepeatsWakeCueOrEatsForegroundCue() {
    // Background fallback notification claims `.wake` once, preventing both follow() and repeat fallback sounds.
    var backgroundRouter = HeyLifeCueRouter()
    let ask = makeAsk(phase: .listening)
    let away = HeyLifeCueRouter.Context(isOnMainThread: false)

    #expect(
        backgroundRouter.shouldAttachWakeSound(for: ask, isFirst: true, isInForeground: false, context: away) == true)
    #expect(backgroundRouter.follow(ask, context: away) == .silent)
    #expect(
        backgroundRouter.shouldAttachWakeSound(for: ask, isFirst: true, isInForeground: false, context: away) == false)
    #expect(
        backgroundRouter.shouldAttachWakeSound(for: ask, isFirst: false, isInForeground: false, context: away) == false)

    // Foreground fallback notification does not attach sound and leaves `.wake` unclaimed for `follow`.
    var foregroundRouter = HeyLifeCueRouter()
    #expect(
        foregroundRouter.shouldAttachWakeSound(for: ask, isFirst: true, isInForeground: true, context: away) == false)
    #expect(foregroundRouter.follow(ask, context: away) == .sound(.wake))

    // Already-played wake (e.g. restored from earlier run) never replays on fallback notification.
    var restoredRouter = HeyLifeCueRouter()
    restoredRouter.markPlayed(askID: ask.id, kind: .wake)
    #expect(
        restoredRouter.shouldAttachWakeSound(for: ask, isFirst: true, isInForeground: false, context: away) == false)
    #expect(restoredRouter.follow(ask, context: away) == .silent)
}

@Test func quietAndRecordingSuppressAudioCuesWithoutReplayingLater() {
    let ask = makeAsk(phase: .listening)

    // Quiet mode (Focus, quiet range, or disabled notification sounds) suppresses both fallback sound and follow sound.
    var quietRouter = HeyLifeCueRouter()
    let quiet = HeyLifeCueRouter.Context(isOnMainThread: false, isQuiet: true, isRecording: false)
    #expect(quietRouter.shouldAttachWakeSound(for: ask, isFirst: true, isInForeground: false, context: quiet) == false)
    #expect(quietRouter.follow(ask, context: quiet) == .silent)
    // Ending quiet later does not replay the suppressed wake.
    #expect(quietRouter.follow(ask, context: .init(isOnMainThread: false)) == .silent)

    // Active recording suppresses audio cues so microphone recording is never interrupted.
    var recordingRouter = HeyLifeCueRouter()
    let recording = HeyLifeCueRouter.Context(isOnMainThread: false, isQuiet: false, isRecording: true)
    #expect(
        recordingRouter.shouldAttachWakeSound(for: ask, isFirst: true, isInForeground: false, context: recording)
            == false)
    #expect(recordingRouter.follow(ask, context: recording) == .silent)
    #expect(recordingRouter.follow(ask, context: .init(isOnMainThread: false)) == .silent)
}
