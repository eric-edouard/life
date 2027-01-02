import AVFAudio
import Foundation
import LifeAppWire
import Testing

@testable import LifeAppCore

/// The voice step over a made-up helper: `life voice owner-…` answers what `answers` says, every ask is kept.
@MainActor private final class VoiceHelper {
    static let job = "00000000-0000-4000-8000-000000000001"
    var answers: [String: (Int32, String)] = [
        "owner-state": (0, #"{"isKnown":false,"state":"needed"}"#),
        "owner-turns": (0, VoiceHelper.heard([])),
        "owner-clip": (0, #"{"wav":"UklGRg=="}"#),
        "owner-confirm": (0, #"{"state":"added","reason":null}"#),
    ]
    var asked: [[String]] = []
    var played: [Data?] = []
    var isVisible = true
    var canPlay = true
    let replay: Replay
    private(set) lazy var setup: Setup = makeSetup()

    init(started: Bool = true, paired: Bool = true) throws {
        replay = try Replay(started: started, paired: paired)
    }

    private func makeSetup() -> Setup {
        replay.setup(
            streamHandler: { args, line in
                guard args.first == "voice" else { return 0 }
                self.asked.append(Array(args.dropFirst()))
                // A real command takes a moment; the replay's 3 s between polls takes none.
                try? await Task.sleep(for: .milliseconds(5))
                let (code, out) = self.answers[args[1]] ?? (1, "")
                for each in out.split(separator: "\n") { line(String(each)) }
                return code
            }, isWindowVisible: { self.isVisible },
            playClip: {
                self.played.append($0)
                return self.canPlay
            })
    }

    static func heard(_ turns: [Int], state: String = "needed", notice: String = "null") -> String {
        let each = turns.map {
            #"{"jobId":"\#(job)","turnIndex":\#($0),"start":1.5,"end":11.25,"text":"Sentence \#($0)"}"#
        }
        return """
            {"state":"\(state)",
            "candidates":[\(each.joined(separator: ","))],
            "unavailable":[],"checking":0,"notice":\(notice)}
            """
    }

    func count(_ verb: String) -> Int { asked.filter { $0.first == verb }.count }

    func until(_ isReached: () -> Bool) async throws {
        for _ in 0..<1000 where !isReached() { try await Task.sleep(for: .milliseconds(5)) }
        #expect(isReached())
    }

    func close() {
        setup.pause()
        replay.supervisor.stop()
    }
}

@MainActor @Suite struct SetupVoiceTests {
    @Test("teach-voice-mac: he reads, plays what Life heard, says it is him, and Life knows his voice")
    func taught() async throws {
        let helper = try VoiceHelper()
        defer { helper.close() }
        let setup: Setup = helper.setup
        await helper.replay.supervisor.refresh()
        setup.jump(to: .voice)
        #expect(setup.step == .voice && setup.canGoBack && setup.voiceQuietAnswer == "Skip for now")
        try await helper.until { helper.count("owner-turns") > 1 }
        #expect(setup.voice.screen == .listen && setup.voice.notice == nil)
        let since = try #require(helper.asked.first?.last)
        let opened = try Date(since, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
        #expect(abs(opened.timeIntervalSinceNow) < 60 && since.hasSuffix("Z"))

        helper.answers["owner-turns"] = (0, VoiceHelper.heard([3]))
        try await helper.until { setup.voice.screen == .confirm }
        #expect(helper.asked.last == ["owner-clip", VoiceHelper.job, "3"])
        #expect(setup.voice.turn?.text == "Sentence 3" && setup.voiceQuietAnswer == "Not me")
        await setup.voice.confirm()
        #expect(helper.count("owner-confirm") == 0 && !setup.voice.isPlayed)
        setup.voice.play()
        #expect(setup.voice.isPlayed && helper.played.last == Data("RIFF".utf8))

        await setup.voice.confirm()
        #expect(setup.voice.screen == .known && setup.voiceQuietAnswer == nil)
        let json = try #require(helper.asked.last?.last)
        let sent = try #require(JSONSerialization.jsonObject(with: Data(json.utf8)) as? NSDictionary)
        let expected: NSDictionary = ["jobId": VoiceHelper.job, "turnIndex": 3, "start": 1.5, "end": 11.25]
        #expect(sent == expected)
        setup.leaveVoice()
        #expect(setup.closingState == .connected && setup.voiceQuietAnswer == nil)
    }

    @Test("teach-voice-not-me: Not me and Back save nothing, and a turn answered for is never offered again")
    func notMe() async throws {
        let helper = try VoiceHelper()
        defer { helper.close() }
        let setup: Setup = helper.setup
        await helper.replay.supervisor.refresh()
        helper.answers["owner-turns"] = (0, VoiceHelper.heard([2, 1]))
        setup.jump(to: .voice)
        try await helper.until { setup.voice.turn?.turnIndex == 2 }
        setup.leaveVoiceScreen()
        try await helper.until { setup.voice.turn?.turnIndex == 1 }
        setup.back()
        let asked = helper.count("owner-turns")
        try await helper.until { helper.count("owner-turns") > asked + 2 }
        #expect(setup.voice.screen == .listen && helper.count("owner-confirm") == 0)
        #expect(setup.closingState == nil)
        setup.back()
        #expect(setup.closingState == .connected)
    }

    @Test("teach-voice-refused: a refused yes says why and listens again; one that failed can be given again")
    func refused() async throws {
        let helper = try VoiceHelper()
        defer { helper.close() }
        let setup: Setup = helper.setup
        await helper.replay.supervisor.refresh()
        helper.answers["owner-turns"] = (0, VoiceHelper.heard([1]))
        helper.answers["owner-confirm"] = (2, "")
        setup.jump(to: .voice)
        try await helper.until { setup.voice.screen == .confirm }
        setup.voice.play()
        await setup.voice.confirm()
        #expect(setup.voice.screen == .confirm && setup.voice.saveFailed)
        helper.answers["owner-confirm"] = (0, #"{"state":"refused","reason":"overlap"}"#)
        await setup.voice.confirm()
        #expect(setup.voice.screen == .listen && setup.voice.notice?.id == "overlap")
        let asked = helper.count("owner-turns")
        try await helper.until { helper.count("owner-turns") > asked + 2 }
        #expect(setup.voice.notice?.id == "overlap")
        // Something newer replaces it, a helper without an answer is said, and a voice known by then ends it.
        helper.answers["owner-turns"] = (0, VoiceHelper.heard([1], notice: #"{"id":"downloading","line":"40%"}"#))
        try await helper.until { setup.voice.notice?.line == "40%" }
        helper.answers["owner-turns"] = (1, "")
        try await helper.until { setup.voice.notice?.id == "unread" }
        helper.answers["owner-turns"] = (0, VoiceHelper.heard([], state: "ready"))
        try await helper.until { setup.voice.screen == .known }
    }

    @Test("teach-voice-clip-unplayable: a clip that can't be played can't be answered for, and isn't offered again")
    func unplayable() async throws {
        let helper = try VoiceHelper()
        defer { helper.close() }
        let setup: Setup = helper.setup
        await helper.replay.supervisor.refresh()
        helper.canPlay = false
        helper.answers["owner-turns"] = (0, VoiceHelper.heard([1]))
        setup.jump(to: .voice)
        try await helper.until { setup.voice.screen == .confirm }
        setup.voice.play()
        #expect(setup.voice.screen == .listen && setup.voice.notice?.id == "no_audio" && !setup.voice.isPlayed)
        let asked = helper.count("owner-turns")
        try await helper.until { helper.count("owner-turns") > asked + 2 }
        #expect(setup.voice.screen == .listen && helper.count("owner-clip") == 1)
    }

    @Test("teach-voice-polling: nothing is read for a window he can't see, once the step is left or the window closed")
    func polling() async throws {
        let helper = try VoiceHelper()
        defer { helper.close() }
        let setup: Setup = helper.setup
        await helper.replay.supervisor.refresh()
        func staysQuiet() async throws {
            try await Task.sleep(for: .milliseconds(50))
            let asked = helper.asked.count
            try await Task.sleep(for: .milliseconds(100))
            #expect(helper.asked.count == asked)
        }
        helper.isVisible = false
        setup.jump(to: .voice)
        try await staysQuiet()
        #expect(helper.asked.isEmpty)
        helper.isVisible = true
        try await helper.until { helper.count("owner-turns") > 1 }
        setup.leaveVoiceScreen()
        try await staysQuiet()
        setup.jump(to: .voice)
        setup.pause()
        try await staysQuiet()
    }

    @Test(
        "teach-voice-left-to-phone: once the phone pairs, setup ends here and the phone asks for his voice",
        arguments: [true, false])
    func leftToPhone(hasVoice: Bool) async throws {
        let helper = try VoiceHelper(paired: false)
        defer { helper.close() }
        let setup: Setup = helper.setup
        helper.answers["owner-state"] = (0, #"{"isKnown":false,"state":"needed"}"#)
        setup.sources = hasVoice ? ["voice"] : []
        try #require(setup.needsTranscriptionSetup != hasVoice)
        await setup.refresh()
        setup.jump(to: .pair)
        setup.pairing.enter()
        helper.replay.info = try answer(started: true, paired: true, wanted: [])
        await setup.refresh()
        try await helper.until { setup.step == .voice || setup.closingState != nil }
        #expect(setup.step != .voice && setup.closingState == .connected && helper.asked.isEmpty)
    }

    @Test("startVoice jumps to VoiceStep only when a pendant is paired, not merely when phonePaired is true")
    func startVoiceRequiresPairedPendant() async throws {
        let helper = try VoiceHelper(started: true, paired: true)
        defer { helper.close() }
        let setup: Setup = helper.setup
        helper.replay.replies["settings"] = (0, #"{"sources":["voice"]}"#, "")
        await helper.replay.supervisor.refresh()
        setup.jump(to: .langs)
        setup.langs = ["English"]
        setup.modeLanguages = ["English"]
        setup.languageMode = .local
        await setup.startVoice()
        #expect(setup.step != .voice && helper.asked.isEmpty)

        helper.replay.integrations = [
            try fixtureIntegration(
                "pendant",
                [
                    "state": "working",
                    "requirements": [
                        ["kind": "device", "what": "phone", "done": true],
                        ["kind": "device", "what": "pendant", "done": true],
                    ],
                ])
        ]
        await helper.replay.supervisor.refresh()
        setup.jump(to: .langs)
        await setup.startVoice()
        #expect(setup.step == .voice && helper.count("owner-state") == 1)
    }

    @Test("voice-to-transcription-and-back: opening transcription from VoiceStep returns on Back, Skip or completion")
    func voiceToTranscriptionAndBack() async throws {
        let helper = try VoiceHelper(started: true, paired: true)
        defer { helper.close() }
        let setup: Setup = helper.setup
        helper.replay.replies["settings"] = (0, #"{"sources":[]}"#, "")
        await helper.replay.supervisor.refresh()

        setup.jump(to: .voice)
        #expect(setup.step == .voice)

        // Back returns to VoiceStep.
        setup.openTranscriptionFromVoice()
        #expect(setup.step == .langs && setup.returnFromLangs == .voice && setup.canGoBack)
        setup.back()
        #expect(setup.step == .voice && setup.returnFromLangs == nil)

        // Skip (advance) returns to VoiceStep.
        setup.openTranscriptionFromVoice()
        #expect(setup.step == .langs && setup.returnFromLangs == .voice)
        setup.advance()
        #expect(setup.step == .voice && setup.returnFromLangs == nil)

        // Completing transcription returns to VoiceStep even without a paired pendant integration.
        setup.openTranscriptionFromVoice()
        setup.langs = ["English"]
        setup.modeLanguages = ["English"]
        setup.languageMode = .local
        await setup.startVoice()
        #expect(setup.step == .voice && setup.returnFromLangs == nil)
    }

    @Test("teach-voice-before-setup: opened before Life is set up, setup itself goes on")
    func beforeSetup() async throws {
        let helper = try VoiceHelper(started: false, paired: false)
        defer { helper.close() }
        await helper.replay.supervisor.refresh()
        helper.setup.openPage("voice")
        #expect(helper.setup.step == .computer && helper.asked.isEmpty)
    }

    @Test(
        "teach-voice-unsaved-key: a backup key he hasn't saved comes before the voice step, from the menu and after pairing"
    )
    func unsavedKeyFirst() async throws {
        let helper = try VoiceHelper()
        defer { helper.close() }
        helper.replay.replies["backup unsaved-key"] = (0, "MADE-UP-KEY\n", "")
        helper.replay.info = try answer(started: true, paired: true, wanted: [], backupKeyUnsaved: true)
        await helper.replay.supervisor.refresh()
        helper.setup.openPage("voice")
        #expect(helper.setup.step == .backup && helper.asked.isEmpty)
        // Saved: the page he had opened comes back, and the helper's older answer doesn't take it away.
        await helper.setup.refresh()
        #expect(helper.setup.backupKey == "MADE-UP-KEY")
        await helper.setup.savedKey()
        await helper.setup.refresh()
        #expect(helper.setup.step == .voice && helper.setup.backupKey == nil && helper.setup.closingState == nil)

        let pairing = try VoiceHelper(paired: false)
        defer { pairing.close() }
        pairing.replay.replies["backup unsaved-key"] = (0, "MADE-UP-KEY\n", "")
        pairing.setup.sources = ["voice"]
        await pairing.setup.refresh()
        pairing.setup.jump(to: .pair)
        pairing.setup.pairing.enter()
        pairing.replay.info = try answer(started: true, paired: true, wanted: [], backupKeyUnsaved: true)
        await pairing.setup.refresh()
        try await pairing.until { pairing.setup.closingState != nil || pairing.setup.step == .backup }
        await pairing.setup.refresh()
        #expect(pairing.setup.step == .backup && pairing.setup.backupKey == "MADE-UP-KEY")
        #expect(pairing.asked.isEmpty)

        // A key made just now, which the helper's last answer doesn't know yet.
        let fresh = try VoiceHelper(paired: false)
        defer { fresh.close() }
        fresh.setup.sources = ["voice"]
        await fresh.setup.refresh()
        fresh.setup.backupKey = "MADE-UP-KEY"
        fresh.setup.jump(to: .pair)
        fresh.setup.pairing.enter()
        fresh.replay.info = try answer(started: true, paired: true, wanted: [])
        await fresh.setup.refresh()
        try await fresh.until { fresh.setup.step == .backup }
        #expect(fresh.setup.closingState == nil && fresh.asked.isEmpty)
    }

    @Test("teach-voice-late-backup-key: a backup that lands while he teaches his voice shows its key, then comes back")
    func lateBackupKey() async throws {
        let helper = try VoiceHelper()
        defer { helper.close() }
        let setup: Setup = helper.setup
        await helper.replay.supervisor.refresh()
        let (gate, open) = AsyncStream.makeStream(of: Void.self)
        helper.replay.holdRun = { args in
            if args.starts(with: ["backup", "start"]) { for await _ in gate { break } }
        }
        helper.replay.replies["backup start /made-up"] = (0, "MADE-UP-KEY\n", "")
        setup.jump(to: .backup)
        setup.folder = try JSONDecoder().decode(
            CloudFolder.self, from: Data(#"{"name":"Made-up Drive","path":"/made-up"}"#.utf8))
        let backup = Task { await setup.startBackup() }
        try await helper.until { setup.startingBackup }
        setup.cancelBackup()
        setup.jump(to: .voice)
        open.yield()
        await backup.value
        #expect(setup.step == .backup && setup.backupKey == "MADE-UP-KEY")
        await setup.savedKey()
        #expect(setup.step == .voice && setup.backupKey == nil && setup.closingState == nil)
    }

    @Test("teach-voice-clip-plays: Life.app's own player plays the voice server's WAV to its end")
    func clipPlays() throws {
        #expect(!ClipPlayer().play(Data("not audio".utf8)))
        // The voice server's shape (`decodeOggWav`): 16 kHz mono 16-bit. Its own clip, when one is given to try.
        let clip = ProcessInfo.processInfo.environment["LIFE_VOICE_CLIP"]
        let wav = try clip.map { try Data(contentsOf: URL(filePath: $0)) } ?? Self.silentWAV(seconds: 1)
        let player = try AVAudioPlayer(data: wav)
        #expect(player.prepareToPlay() && player.duration >= 1)
        #expect(player.format.sampleRate == 16_000 && player.format.channelCount == 1)
    }

    static func silentWAV(seconds: Int) -> Data {
        func bytes(_ value: some FixedWidthInteger) -> Data { withUnsafeBytes(of: value.littleEndian) { Data($0) } }
        let size = UInt32(seconds * 32_000)
        // One step per part: as a single sum, the compiler gives up on its type.
        var wav = Data("RIFF".utf8)
        wav += bytes(size + 36)
        wav += Data("WAVEfmt ".utf8)
        wav += bytes(UInt32(16))
        wav += bytes(UInt16(1))
        wav += bytes(UInt16(1))
        wav += bytes(UInt32(16_000))
        wav += bytes(UInt32(32_000))
        wav += bytes(UInt16(2))
        wav += bytes(UInt16(16))
        wav += Data("data".utf8)
        wav += bytes(size)
        return wav + Data(count: Int(size))
    }
}
