import AppKit
import LifeAppCore
import LifeAppWire
import Testing
@testable import LifeApp

/// Every state of the voice step on the real page, over a made-up helper.
@MainActor
@Suite(.serialized)
internal struct SetupVoiceRenderedUITests {
    private static let job: String = "00000000-0000-4000-8000-000000000001"

    /// What `life voice owner-…` answers, changed while a page is up.
    @MainActor
    private final class VoiceAnswers {
        var turns: [String: Any] = [
            "state": "needed", "candidates": [[String: Any]](), "notice": NSNull(),
        ]
        var confirm: (code: Int32, out: [String: Any]) = (0, ["state": "added", "reason": NSNull()])

        func answer(_ verb: String) -> (Int32, [String: Any]) {
            switch verb {
            case "owner-turns": (0, turns)
            case "owner-clip": (0, ["wav": Data(count: 4).base64EncodedString()])
            case "owner-confirm": (confirm.code, confirm.out)
            default: (0, ["isKnown": false, "state": "needed"])
            }
        }
    }

    private func open(_ answers: VoiceAnswers) async throws -> (page: Page, words: TeachVoiceWords) {
        let page: Page = try .init(
            info: ["started": true, "phonePaired": true], step: .computer,
            stream: { args, line in
                guard args.first == "voice" else { return 0 }
                let (code, out): (Int32, [String: Any]) = answers.answer(args[1])
                if let json = try? JSONSerialization.data(withJSONObject: out) {
                    line(String(bytes: json, encoding: .utf8) ?? "")
                }
                return code
            })
        await page.show { true }
        page.setup.jump(to: .voice)
        return (page, try #require(page.setup.catalog?.teachVoice))
    }

    @Test("rendered-voice-step: the sentence, the clip, an answer that couldn't be saved, and Life knows his voice")
    internal func taught() async throws {
        let answers: VoiceAnswers = .init()
        let (page, words): (Page, TeachVoiceWords) = try await open(answers)
        defer { page.close() }
        await page.settle { page.says(words.listen.waiting) }
        for line in [words.listen.title, words.listen.lead, words.listen.hint, words.sentence] {
            #expect(page.says(line), "\(line)")
        }
        // The cloud may transcribe it, and a backup holds its audio.
        #expect(page.says("It can take a minute to reach this Mac.") && !page.says("stays on"))
        #expect(page.button("Skip for now") != nil && page.button("Back") != nil)
        try await page.capture("mac-voice-1-listen")

        answers.turns["candidates"] = [
            ["jobId": Self.job, "turnIndex": 3, "start": 1.5, "end": 11, "text": words.sentence]
        ]
        page.setup.jump(to: .voice)
        await page.settle { page.says(words.confirm.title) }
        #expect(page.says(words.confirm.heard) && page.button(words.confirm.play) != nil)
        #expect(page.button(words.confirm.no) != nil && page.button("Skip for now") == nil)
        try await page.capture("mac-voice-2-confirm")

        // His yes is on a clip he played: before that it takes no tap.
        #expect(page.button(words.confirm.yes)?.isAccessibilityEnabled?() == false)
        _ = page.button(words.confirm.play)?.accessibilityPerformPress?()
        await page.settle { page.setup.voice.isPlayed }
        #expect(page.button(words.confirm.yes)?.isAccessibilityEnabled?() == true)
        answers.confirm = (2, [:])
        _ = page.button(words.confirm.yes)?.accessibilityPerformPress?()
        await page.settle { page.says(words.notSaved) }
        #expect(page.says(words.notSaved))
        try await page.capture("mac-voice-2-not-saved")

        answers.confirm = (0, ["state": "added", "reason": NSNull()])
        _ = page.button(words.confirm.yes)?.accessibilityPerformPress?()
        await page.settle { page.says(words.known.title) }
        #expect(page.says("Saved on this Mac") && page.button(words.confirm.no) == nil)
        try await page.capture("mac-voice-4-known")
        _ = page.button(words.known.answer)?.accessibilityPerformPress?()
        await page.settle { page.setup.closingState != nil }
        #expect(page.setup.closingState == .connected)
    }

    @Test(
        "rendered-voice-notices: each says its words, a listening one shows the sentence, one that can be mended a button"
    )
    internal func notices() async throws {
        let answers: VoiceAnswers = .init()
        let (page, words): (Page, TeachVoiceWords) = try await open(answers)
        defer { page.close() }
        for (id, notice) in words.notices.sorted(by: { $0.key < $1.key }) {
            let line = id == "failed" ? "Voice recognition setup stopped." : "Downloading, 40%."
            answers.turns["notice"] = ["id": id, "line": line]
            page.setup.jump(to: .voice)
            await page.settle { page.setup.voice.notice?.id == id && page.says(notice.title) }
            #expect(page.says(notice.title), "\(id)")
            #expect(page.says(notice.lead.replacingOccurrences(of: "{line}", with: line)), "\(id)")
            #expect(page.says(words.sentence) == notice.isListening, "\(id)")
            if let button = notice.button { #expect(page.button(button) != nil, "\(id)") }
            try await page.capture("mac-voice-3-\(id)")
        }
        #expect(words.notices.count == 16)
    }

    @Test("rendered-voice-transcription-round-trip: not_set_up opens LangsStep and Back returns to VoiceStep")
    internal func transcriptionRoundTrip() async throws {
        let answers: VoiceAnswers = .init()
        answers.turns["notice"] = ["id": "not_set_up", "line": NSNull()]
        let (page, words): (Page, TeachVoiceWords) = try await open(answers)
        defer { page.close() }
        let notice: TeachVoiceWords.Notice = try #require(words.notices["not_set_up"])
        let buttonLabel: String = try #require(notice.button)
        await page.settle { page.setup.voice.notice?.id == "not_set_up" && page.says("Transcription") }
        #expect(page.says("Transcription"))
        #expect(page.says("Choose where to process recordings."))
        #expect(page.says("You’ll come back here to teach Life your voice."))
        #expect(page.buttonCount(buttonLabel) == 1)

        _ = page.button(buttonLabel)?.accessibilityPerformPress?()
        await page.settle { page.setup.step == .langs }
        #expect(page.setup.step == .langs && page.setup.returnFromLangs == .voice)
        #expect(page.button("Back") != nil)

        _ = page.button("Back")?.accessibilityPerformPress?()
        await page.settle { page.setup.step == .voice }
        #expect(page.setup.step == .voice && page.setup.returnFromLangs == nil)
    }
}
