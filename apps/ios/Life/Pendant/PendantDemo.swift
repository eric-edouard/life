#if DEBUG
    import Capture
    import CaptureTypes
    import Incidents
    import ServerAPI
    import SourceStore
    import SwiftUI
    import Timeline
    import Upload
    import Wire

    /// The Pendant's page over made-up facts, instead of the app: `-pendantDemo <state>` on launch. `live` plays a passage
    /// arriving: its sound crossing, its words landing, its voices named. With `-pendantDemoFile <path>`, over one answer of
    /// the voice server kept on the Mac, so a design can be judged on real speech that never enters the repo.
    struct PendantDemo: View {
        enum State: String { case live, settled, away, low }

        let state: State
        @SwiftUI.State private var step = 0

        static var selected: State? {
            argument("-pendantDemo").flatMap(State.init)
        }

        private static func argument(_ name: String) -> String? {
            CommandLine.arguments.drop { $0 != name }.dropFirst().first
        }

        var body: some View {
            CapturePendantScreen(capture: facts, latest: latest, journey: journey, actions: .demo)
                .task { if state == .live { await play() } }
        }

        private func play() async {
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(Self.beat)) } catch { return }
                step = (step + 1) % Self.steps
            }
        }

        private static let beat = 2.5
        private static let steps = 9

        private var facts: CaptureFacts {
            let now = Date.now
            let seen = state == .away ? now.addingTimeInterval(-2_400) : now
            var status = CaptureStatus()
            status.connection = state == .away ? .disconnected(UUID(), .linkLost(nil)) : .ready(UUID())
            status.recording = state == .away ? .unknown : .recording(confirmedAt: seen)
            status.lastKnownRecording = Observed(.recording, at: seen)
            status.batteryPercent = Observed(state == .low ? 12 : 82, at: seen)
            (status.lastContact, status.lastReply) = (seen, seen)
            return CaptureFacts(
                status: status, context: CaptureContext(hasKnownPendant: true, connectionSince: seen),
                recordingSince: now.addingTimeInterval(-11_520), batteryLife: BatteryLife(recording: 6))
        }

        private var journey: SoundJourney {
            let pendant: (UInt64, Duration) = state == .live && step == 0 ? (90, .seconds(190)) : (0, .zero)
            let phone: Duration = state == .live && step == 1 ? .seconds(170) : .zero
            return SoundJourney(
                held: whatIsNotOnTheMac(
                    backlog: state == .away
                        ? nil : Observed(Backlog(pages: pendant.0, estimatedDuration: pendant.1), at: .now),
                    uploads: UploadStatus(
                        unsent: state == .away ? .seconds(1_260) : phone, sentThrough: .now, heardThrough: .now),
                    now: .now),
                wordless: latest.wordless, isPaired: true, isComputerAway: state == .away, now: .now)
        }

        private static let file: LatestTurns? = argument("-pendantDemoFile").flatMap { path in
            do {
                return try JSONDecoder.wire.decode(LatestTurns.self, from: Data(contentsOf: URL(filePath: path)))
            } catch {
                return nil
            }
        }

        private var latest: LatestTurns {
            var passages = Self.file?.passages ?? Self.made
            guard state == .live, let newest = passages.first else {
                return LatestTurns(passages: passages, wordless: .init())
            }
            let isWriting = step == 2 || step == 3
            if step < 4 {
                passages.removeFirst()
            } else if step < 7 {
                passages[0] = Self.unheard(newest, voices: step == 4 ? .waiting : .identifying)
            }
            return LatestTurns(passages: passages, wordless: .init(writingSeconds: isWriting ? 112 : 0))
        }

        /// A passage before its voices were listened to: its words, and nobody.
        private static func unheard(
            _ passage: LatestTurns.Passage, voices: LatestTurns.Listening
        ) -> LatestTurns.Passage {
            var passage = passage
            passage.voices = voices
            for index in passage.turns.indices {
                passage.turns[index].speaker = .init(.pending, voice: passage.turns[index].speaker.voice)
            }
            return passage
        }

        private static let you = LatestTurns.Speaker(.recognized, voice: "eli", name: "Eli", isOwner: true, match: 0.94)
        private static let nadia = LatestTurns.Speaker(.guess, voice: "nadia", name: "Nadia", match: 0.63)
        private static let tomas = LatestTurns.Speaker(.named, voice: "tomas", name: "Tomas")

        private static func passage(
            _ id: String, minutesAgo: Double, _ turns: [(LatestTurns.Speaker, String)]
        ) -> LatestTurns.Passage {
            .init(
                jobId: id, startAt: .now.addingTimeInterval(-minutesAgo * 60), voices: .done,
                turns: turns.enumerated().map { .init(turnIndex: $0, text: $1.1, speaker: $1.0) })
        }

        /// Speech as it comes: scraps, talk over talk, a monologue, voices nobody knows.
        private static let made = [
            passage(
                "c", minutesAgo: 2,
                [
                    (you, "Wait, which Saturday."),
                    (nadia, "The, the one after. No, sorry, this one, because the ferry is, it leaves at nine."),
                    (you, "Okay."),
                    (tomas, "Nine is early."),
                    (
                        nadia,
                        "I know, but the other one is at four and then you get there and everything is closed and we "
                            + "did that last time, remember, we ended up eating crackers on the steps and it was "
                            + "raining and Tomas had only brought the one jacket, so I really would rather get up "
                            + "early for once and have the whole day, and we can sleep on the boat anyway."
                    ),
                    (you, "Yeah. Yeah, fine. Nine."),
                ]),
            passage(
                "b", minutesAgo: 9,
                [
                    (.init(.unmatched, voice: "b1"), "Hi, is it for two?"),
                    (you, "Three, actually. One more is coming."),
                    (.init(.unmatched, voice: "b1"), "No problem. Inside or outside?"),
                    (.init(.unmatched, voice: "b22"), "Table six is free."),
                    (.init(.tooShort, voice: "b3"), "Mm."),
                    (you, "Outside, if it stays dry."),
                ]),
            passage("a", minutesAgo: 31, [(you, "Remind me to call the garage before noon.")]),
        ]
    }

    extension PendantActions {
        @MainActor fileprivate static var demo: PendantActions { PendantActions(capture: .preview()) }
    }
#endif
