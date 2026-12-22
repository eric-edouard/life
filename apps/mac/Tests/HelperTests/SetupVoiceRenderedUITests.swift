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
            "state": "needed", "candidates": [[String: Any]](), "isKeptHere": true, "notice": NSNull(),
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
        await page.settle { page.setup.voice.isKeptHere }
        #expect(page.says("It can take a minute to reach this Mac. Your voice stays on it."))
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
        await page.settle { page.says("You’re connected") }
        #expect(page.setup.closingState == .connected)
    }

    @Test(
        "teach-voice-stays-here: with audio sent to the cloud, or the choice unread, it never says his voice stays here",
        arguments: [false, nil] as [Bool?])
    internal func sentToTheCloud(isKeptHere: Bool?) async throws {
        let answers: VoiceAnswers = .init()
        answers.turns["isKeptHere"] = isKeptHere
        let (page, words): (Page, TeachVoiceWords) = try await open(answers)
        defer { page.close() }
        await page.settle { page.says("It can take a minute to reach this Mac.") }
        try await Task.sleep(for: .milliseconds(200))
        #expect(page.says("It can take a minute to reach this Mac.") && !page.says(words.listen.privacy))
        #expect(!page.setup.voice.isKeptHere)
        try await page.capture("mac-voice-1-listen-cloud")
    }

    @Test(
        "rendered-voice-notices: each says its words, a listening one shows the sentence, one that can be mended a button"
    )
    internal func notices() async throws {
        let answers: VoiceAnswers = .init()
        let (page, words): (Page, TeachVoiceWords) = try await open(answers)
        defer { page.close() }
        for (id, notice) in words.notices.sorted(by: { $0.key < $1.key }) {
            answers.turns["notice"] = ["id": id, "line": "Downloading, 40%."]
            page.setup.jump(to: .voice)
            await page.settle { page.setup.voice.notice?.id == id && page.says(notice.title) }
            #expect(page.says(notice.title), "\(id)")
            #expect(page.says(notice.lead.replacingOccurrences(of: "{line}", with: "Downloading, 40%.")), "\(id)")
            #expect(page.says(words.sentence) == notice.isListening, "\(id)")
            if let button = notice.button { #expect(page.button(button) != nil, "\(id)") }
            try await page.capture("mac-voice-3-\(id)")
        }
        #expect(words.notices.count == 16)
    }
}
