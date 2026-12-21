import PendantProtocol
import CaptureTypes
import Foundation
import Testing

@Test func firstPendantOffersRecognitionAfterSkippingPhoneSetup() {
    let phone = VoiceInvitation(server: "first", hasPendant: false)
    let pendant = VoiceInvitation(server: "first", hasPendant: true)
    #expect(phone.dismissalID == "first")
    #expect(pendant.dismissalID != phone.dismissalID)
    #expect(pendant.dismissalID == VoiceInvitation(server: "first", hasPendant: true).dismissalID)
    #expect(pendant.dismissalID != VoiceInvitation(server: "other", hasPendant: true).dismissalID)
}

@Test func voiceExerciseRequiresFreshSettlementAndUninterruptedRecording() throws {
    let id = UUID()
    let now = Date.now
    var state = CaptureStatus()
    state.deviceKind = .omi
    state.connection = .resting(id)
    func begin() -> VoiceExercise? {
        VoiceExercise(status: state, paired: id, kind: .omi, syncedSince: now)
    }
    state.sync = .failed(.noReply)
    #expect(begin() == nil)
    state.sync = .caughtUp(at: now.addingTimeInterval(-1))
    #expect(begin() == nil)
    state.sync = .caughtUp(at: now)
    let exercise = try #require(begin())
    #expect(!exercise.canSpeak(state, paired: UUID()))
    state.linksUp += 1
    #expect(!exercise.canSpeak(state, paired: id))
    state.connection = .ready(id)
    #expect(begin() == nil)
    state.deviceKind = .limitless
    state.recording = .paused(confirmedAt: now)
    #expect(VoiceExercise(status: state, paired: id, kind: .limitless, syncedSince: now) == nil)
    state.recording = .recording(confirmedAt: now)
    #expect(VoiceExercise(status: state, paired: id, kind: .limitless, syncedSince: now) != nil)
}

@Test func wakeGuideResumesFromRecordingTimeAndFinishesBeforeCap() {
    let start = Date(timeIntervalSince1970: 100)
    func cue(_ seconds: Double) -> WakeCue {
        WakeCue(start: start, now: start.addingTimeInterval(seconds))
    }
    #expect(cue(0) == .speak(1))
    #expect(cue(2.99) == .speak(1))
    #expect(cue(3) == .pause(1))
    #expect(cue(4) == .speak(2))
    #expect(cue(7) == .pause(2))
    #expect(cue(8) == .speak(3))
    #expect(cue(10.99) == .speak(3))
    #expect(cue(11) == .finished)
    #expect(cue(18) == .finished)
    #expect((3..<20).contains(WakeCue.duration))
}

@Test func concurrentVoiceOffersRespectSaveRemovalAndPairingReset() {
    var checks = VoiceProfileChecks()
    let inbox = checks.begin()
    let pendant = checks.begin()
    let saved = checks.begin()
    checks.resolve(saved, hasProfile: true)
    checks.resolve(pendant, hasProfile: false)
    checks.resolve(inbox, hasProfile: false)
    #expect(checks.hasProfile == true)
    let oldReady = checks.begin()
    let removed = checks.begin()
    checks.resolve(removed, hasProfile: false)
    checks.resolve(oldReady, hasProfile: true)
    #expect(checks.hasProfile == false)
    let oldServer = checks.begin()
    checks.reset()
    checks.resolve(oldServer, hasProfile: true)
    #expect(checks.hasProfile == nil)
    #expect(!checks.isThin)

    let thinTicket = checks.begin()
    checks.resolve(thinTicket, hasProfile: true, isThin: true)
    #expect(checks.hasProfile == true)
    #expect(checks.isThin)
    let fullTicket = checks.begin()
    checks.resolve(fullTicket, hasProfile: true, isThin: false)
    #expect(!checks.isThin)
}

@Test func preflightOnlyReusesTheFreshLinkedDevice() throws {
    let id = UUID()
    let now = Date.now
    var state = CaptureStatus()
    state.deviceKind = .omi
    #expect(VoicePreflight(status: state, paired: id, kind: .omi, now: now) == nil)
    state.connection = .ready(id)
    let request = try #require(VoicePreflight(status: state, paired: id, kind: .omi, now: now))
    func matches(_ seconds: Double, paired: UUID? = nil, kind: DeviceKind = .omi) -> Bool {
        request.matches(state, paired: paired ?? id, kind: kind, now: now.addingTimeInterval(seconds))
    }
    #expect(matches(0))
    state.connection = .resting(id)
    #expect(matches(15))
    #expect(!matches(15.1))
    #expect(!matches(-1))
    #expect(!matches(1, paired: UUID()))
    #expect(!matches(1, kind: .limitless))
    state.sync = .failed(.noReply)
    #expect(!matches(1))
    state.sync = .caughtUp(at: now)
    let fresh = VoicePreflight(status: state, paired: id, kind: .omi, now: now.addingTimeInterval(10))
    #expect(fresh?.requested == now)
    #expect(VoicePreflight(status: state, paired: id, kind: .omi, now: now.addingTimeInterval(16)) == nil)
    state.linksUp += 1
    #expect(!matches(1))
}

@Test func pendantVoiceReadinessSurfacesLiveSyncAndPreflightState() throws {
    let id = UUID()
    let now = Date(timeIntervalSince1970: 1_000)
    var state = CaptureStatus()
    state.deviceKind = .omi

    // Disconnected or unpaired waits honestly without pretending to sync.
    let disconnected = PendantVoiceReadiness(status: state, paired: id, kind: .omi, preflight: nil, now: now)
    #expect(disconnected == .waiting)
    #expect(disconnected.startingProgress == nil)
    #expect(disconnected.promptLine.contains("record on iPhone"))

    // Active download surfaces counts and bounded progress.
    state.connection = .ready(id)
    state.sync = .downloading(DrainProgress(expected: 20, received: 5, settled: 3))
    let downloading = PendantVoiceReadiness(status: state, paired: id, kind: .omi, preflight: nil, now: now)
    #expect(downloading == .syncing(received: 5, expected: 20))
    #expect(downloading.startingProgress == 0.25)
    #expect(downloading.promptLine.contains("5 of 20"))
    #expect(downloading.startingLine.contains("5 of 20"))

    // Persisting uses settled counts and caps progress at 1.0 even if settled overshoots.
    state.sync = .persisting(DrainProgress(expected: 10, received: 10, settled: 12))
    let persisting = PendantVoiceReadiness(status: state, paired: id, kind: .omi, preflight: nil, now: now)
    #expect(persisting == .syncing(received: 12, expected: 10))
    #expect(persisting.startingProgress == 1)
    #expect(persisting.startingLine.contains("10 of 10"))

    // Fresh preflight that settled into a speakable Omi resting state reports ready immediately.
    state.connection = .ready(id)
    state.sync = .idle
    let preflight = try #require(VoicePreflight(status: state, paired: id, kind: .omi, now: now))
    #expect(
        PendantVoiceReadiness(
            status: state, paired: id, kind: .omi, preflight: preflight, now: now.addingTimeInterval(1))
            == .checking)
    state.connection = .resting(id)
    state.sync = .caughtUp(at: now.addingTimeInterval(2))
    let ready = PendantVoiceReadiness(
        status: state, paired: id, kind: .omi, preflight: preflight, now: now.addingTimeInterval(3))
    #expect(ready == .ready)
    #expect(ready.promptLine == "Your pendant is ready.")
    #expect(ready.startingProgress == nil)

    // Without an active preflight (e.g. Omi resting since an old batch, or after the 15 s preflight expires),
    // never claim work is running in the background or that Start will skip syncing.
    let expiredReady = PendantVoiceReadiness(
        status: state, paired: id, kind: .omi, preflight: preflight, now: now.addingTimeInterval(16))
    #expect(expiredReady == .idle)
    #expect(!expiredReady.promptLine.contains("background"))
    let restingNoPreflight = PendantVoiceReadiness(
        status: state, paired: id, kind: .omi, preflight: nil, now: now.addingTimeInterval(3))
    #expect(restingNoPreflight == .idle)

    // Paused Limitless tells the owner it is paused rather than pretending to get ready in the background.
    var limitless = CaptureStatus()
    limitless.deviceKind = .limitless
    limitless.connection = .ready(id)
    limitless.recording = .paused(confirmedAt: now)
    let paused = PendantVoiceReadiness(status: limitless, paired: id, kind: .limitless, preflight: nil, now: now)
    #expect(paused == .paused)
    #expect(paused.promptLine.contains("paused"))

    // Failed sync falls back to waiting rather than claiming background progress.
    state.sync = .failed(.noReply)
    #expect(
        PendantVoiceReadiness(
            status: state, paired: id, kind: .omi, preflight: preflight, now: now.addingTimeInterval(4))
            == .waiting)
}

@Test func voiceNotificationPromptAndLiveWakeConfirmationBehaveCleanly() {
    #expect(VoiceNotificationPrompt.authorized.headline == nil)
    #expect(VoiceNotificationPrompt.authorized.actionLabel == nil)
    #expect(VoiceNotificationPrompt.notDetermined.actionLabel == "Turn on notifications")
    #expect(VoiceNotificationPrompt.denied.actionLabel == "Open Settings")
    for prompt in [VoiceNotificationPrompt.notDetermined, .denied] {
        #expect(prompt.headline?.contains("—") == false)
        #expect(prompt.detail?.contains("—") == false)
    }

    let entered = Date(timeIntervalSince1970: 5_000)
    let confirmation = LiveWakeConfirmation(enteredReadyAt: entered)
    #expect(!confirmation.hasHeardWake(lastWakeAt: nil))
    #expect(!confirmation.hasHeardWake(lastWakeAt: entered.addingTimeInterval(-1)))
    #expect(confirmation.hasHeardWake(lastWakeAt: entered))
    #expect(confirmation.hasHeardWake(lastWakeAt: entered.addingTimeInterval(3)))
}
