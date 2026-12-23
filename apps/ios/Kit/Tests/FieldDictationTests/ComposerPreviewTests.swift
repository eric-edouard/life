import Foundation
@testable import FieldDictation
@testable import ServerAPI
import Testing

private let kPreviewLevel: Float = 0.1
private let kAppleLevel: Float = 0.2
private let kPreviewIntervalMs: Int = 5

@MainActor @Test func hostComposerPreviewsNeverBecomeDraftsOrSendInsteadOfTheFinal() async throws {
    let source = DictationDestination(
        begin: { _ in
            DictationRun(level: { kPreviewLevel }, previewAudio: { Data([1]) }, finish: { Data([2]) })
        },
        words: { bytes in bytes == Data([1]) ? "part" : "the whole sentence" })
    let other = DictationDestination(
        begin: { _ in throw Dictation.StartFailure.notStarted },
        words: { _ in
            Issue.record("wrong route"); return ""
        })
    let run = Dictation(begin: other.begin, words: other.words) { false }
    run.route(to: .pairedHost, apple: other, host: source, remote: other, target: .composer)
    #expect(run.hasLivePreview)
    run.previewEvery = .milliseconds(kPreviewIntervalMs)
    run.start()
    try await until { run.preview == "part" }
    #expect(run.phase == .listening && run.landed == nil)
    run.send()
    try await until { run.landed != nil }
    #expect(run.preview.isEmpty && run.landed?.words == "the whole sentence")
    #expect(run.landed?.shouldSend(to: .composer) == true)
    run.start()
    try await until { run.preview == "part" }
    run.cancel()
    #expect(run.phase == .rest && run.preview.isEmpty)
}

@MainActor @Test(arguments: [PhoneDictationMode.appleOnDevice, .remote])
func modesWithoutNativeLivePreviewNeverStreamComposerPreviews(_ mode: PhoneDictationMode) async throws {
    var previewCalls: Int = 0
    let active = DictationDestination(
        begin: { _ in
            DictationRun(
                level: { kAppleLevel },
                previewAudio: {
                    previewCalls += 1
                    return Data([1])
                },
                finish: { Data([2]) })
        },
        words: { _ in "\(mode.rawValue) final" })
    let unused = DictationDestination(
        begin: { _ in throw Dictation.StartFailure.notStarted },
        words: { _ in "" })
    let run = Dictation(begin: unused.begin, words: unused.words) { false }
    let target: ServerClient.DictationTarget = mode == .remote ? .composerRemote : .composer
    run.route(
        to: mode,
        apple: mode == .appleOnDevice ? active : unused,
        host: unused,
        remote: mode == .remote ? active : unused,
        target: target)
    #expect(!run.hasLivePreview)
    run.previewEvery = .milliseconds(kPreviewIntervalMs)
    run.start()
    try await until { run.phase == .listening }
    try await Task.sleep(for: .milliseconds(30))
    #expect(previewCalls == 0 && run.preview.isEmpty)
    run.send()
    try await until { run.landed != nil }
    #expect(run.landed?.words == "\(mode.rawValue) final")
}

@Test func stablePreviewCommitsAgreedPrefixAppendOnlyAndNeverJumpsOnCorrections() {
    var preview = StablePreview()
    // First unconfirmed hypothesis is held back so tentative words don't flicker.
    #expect(preview.ingest("Please bring the") == "")
    // Thinking pause: recognizer adds a tentative period at the hypothesis tail; strip it so resumed speech is clean.
    #expect(preview.ingest("Please bring the.") == "Please bring the")
    // Speech resumes; volatile tail ("note") stays uncommitted while "blue" waits for confirmation.
    #expect(preview.ingest("Please bring the blue note") == "Please bring the")
    // "blue" confirms while "note" is corrected to "notebook" before ever appearing.
    #expect(preview.ingest("Please bring the blue notebook from") == "Please bring the blue")
    // Earlier revision ("blue" -> "green") never rewrites committed words, and stable tail still appends.
    #expect(preview.ingest("Please bring the green notebook from the") == "Please bring the blue notebook from")
    // Retraction never shortens committed text.
    #expect(preview.ingest("Please bring") == "Please bring the blue notebook from")
    // Three cumulative earlier merges shifting indices by -3 never drift the anchor ("from" / "the" / "kitchen" / "now").
    #expect(preview.ingest("Please bring green notebook from the kitchen") == "Please bring the blue notebook from the")
    #expect(
        preview.ingest("Please bring green notebook from the kitchen now")
            == "Please bring the blue notebook from the kitchen")
    #expect(
        preview.ingest("Bring green notebook from the kitchen now please")
            == "Please bring the blue notebook from the kitchen now")
    #expect(
        preview.ingest("Green notebook from the kitchen now please thanks")
            == "Please bring the blue notebook from the kitchen now please")
    #expect(
        preview.ingest("Green notebook from the kitchen now please thanks.")
            == "Please bring the blue notebook from the kitchen now please thanks")

    // What he reads: every heard word at once, the uncommitted ones corrected in place, never a pause's period.
    var live = StablePreview()
    live.ingest("Please bring the.")
    #expect(live.shown == "Please bring the")
    live.ingest("Please bring the blue note")
    #expect(live.shown == "Please bring the blue note")
    live.ingest("Please bring the blue notebook from")
    #expect(live.shown == "Please bring the blue notebook from")
    live.ingest("Please")
    #expect(live.shown == "Please bring the blue notebook from" || live.shown == "Please bring the blue")

    // Regression: retracting exactly 1, 2, or 3 committed words never traps on anchor bounds.
    var retracted = StablePreview()
    #expect(retracted.ingest("please bring the blue") == "")
    #expect(retracted.ingest("please bring the blue notebook") == "please bring the blue")
    #expect(retracted.ingest("please bring") == "please bring the blue")
    #expect(retracted.ingest("please bring the") == "please bring the blue")
    #expect(retracted.ingest("please") == "please bring the blue")
}

@MainActor @Test func anEmptyFinalNeverSendsAPreviewOrAnExistingComposerDraftAndKeepsAudioForRetry() async throws {
    let run = Dictation(
        begin: { _ in DictationRun(level: { 0 }, previewAudio: { Data([1]) }, finish: { Data([2]) }) },
        words: { $0 == Data([1]) ? "guess" : " " }, refused: { false })
    run.target = .composer
    run.hasLivePreview = true
    run.previewEvery = .milliseconds(kPreviewIntervalMs)
    run.start()
    try await until { run.preview == "guess" }
    run.send()
    try await until { run.phase == .rest }
    #expect(run.landed == nil && run.preview.isEmpty && run.problem == .notWrittenRetry(Data([2])))
}
