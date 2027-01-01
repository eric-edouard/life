import Foundation
import Testing

@testable import FieldDictation

/// His computer's words show as he speaks; only the final ones land, and no run sees another's.
@MainActor @Test func previewsShowWhileHeSpeaksAndNeverLandOrSend() async throws {
    let run = Dictation(
        begin: { _ in DictationRun(level: { 0 }, audioSoFar: { Data([1]) }, finish: { Data([2]) }) },
        words: { _ in .init(text: "the whole sentence") }, refused: { false })
    run.composes { _ in .init(text: "the whole.", isFromHost: true) }
    (run.aheadEvery, run.previewEvery) = (.milliseconds(5), .milliseconds(5))
    run.start()
    try await until { run.preview == "the whole" }
    #expect(run.phase == .listening && run.landed == nil && run.heardSoFar == "the whole")
    run.send()
    try await until { run.landed != nil }
    #expect(run.landed?.words == "the whole sentence" && run.landed?.shouldSend(to: .composer) == true)
    run.start()
    #expect(run.preview.isEmpty, "the next one starts over")
    try await until { run.preview == "the whole" }
    run.cancel()
    #expect(run.phase == .rest && run.preview.isEmpty)
}

@MainActor @Test func anEmptyFinalNeverLandsThePreview() async throws {
    let audio = Data(count: 16_000)
    let run = Dictation(
        begin: { _ in DictationRun(level: { 0 }, audioSoFar: { Data([1]) }, finish: { audio }) },
        words: { _ in .init(text: " ") }, refused: { false })
    run.composes { _ in .init(text: "guess", isFromHost: true) }
    run.aheadEvery = .milliseconds(5)
    run.start()
    try await until { run.preview == "guess" }
    run.send()
    try await until { run.phase == .rest }
    #expect(run.landed == nil && run.problem == .nothingHeard(audio))
}

@Test func wordsTwoHearingsAgreeOnNeverChange() {
    func shown(_ heard: String...) -> String {
        var preview = StablePreview()
        for words in heard { preview.ingest(words) }
        return preview.shown
    }
    #expect(shown("Please bring the.") == "Please bring the")
    #expect(
        shown("Please bring the.", "Please bring the blue note", "Please bring the blue notebook from")
            == "Please bring the blue notebook from")
    #expect(
        shown(
            "Please bring the blue notebook", "Please bring the blue notebook from",
            "Please bring the green notebook from the") == "Please bring the blue notebook from the")
    for short in ["please bring", "please bring the", "please"] {
        #expect(
            shown("please bring the blue", "please bring the blue notebook", short)
                == "please bring the blue notebook")
    }
}
