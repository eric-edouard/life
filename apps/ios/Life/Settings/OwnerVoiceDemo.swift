#if DEBUG
    import LifeUI
    import LifeWire
    import ServerAPI
    import SwiftUI

    /// Synthetic screenshot poses for owner-voice teaching (`-ownerVoiceDemo <state>`):
    /// `thin`, `thinNoRecording`, `thinNoClips`, `clip`, `end`, `endLearning`, `unavailable`, `noRecording`. Uses made-up clips and a quiet local tone only.
    struct OwnerVoiceDemo: View {
        enum State: String {
            case thin, thinNoRecording, thinNoClips, clip, end, endLearning, unavailable, noRecording
        }

        let state: State
        @Environment(PlaybackStore.self) private var playback

        static var selected: State? {
            CommandLine.arguments.drop { $0 != "-ownerVoiceDemo" }.dropFirst().first.flatMap(State.init)
        }

        private static let demoJob = "00000000-0000-4000-8000-000000000042"

        private static let clips: [OwnerVoiceCandidate] = [
            OwnerVoiceCandidate(
                jobId: demoJob, turnIndex: 0, start: 0, end: 5.6, day: "2026-12-20",
                words: [
                    .init(text: "Hey", start: 0.0, end: 0.35),
                    .init(text: "Life,", start: 0.35, end: 0.75),
                    .init(text: "remind", start: 0.85, end: 1.25),
                    .init(text: "me", start: 1.25, end: 1.45),
                    .init(text: "to", start: 1.45, end: 1.65),
                    .init(text: "call", start: 1.7, end: 2.0),
                    .init(text: "the", start: 2.0, end: 2.2),
                    .init(text: "garage", start: 2.2, end: 2.75),
                    .init(text: "tomorrow", start: 2.85, end: 3.45),
                    .init(text: "morning", start: 3.45, end: 4.05),
                    .init(text: "about", start: 4.1, end: 4.55),
                    .init(text: "the", start: 4.55, end: 4.75),
                    .init(text: "winter", start: 4.75, end: 5.15),
                    .init(text: "tyres.", start: 5.15, end: 5.6),
                ]
            ),
            OwnerVoiceCandidate(
                jobId: demoJob, turnIndex: 1, start: 6.0, end: 10.2, day: "2026-12-19",
                words: [
                    .init(text: "Hey", start: 6.0, end: 6.3),
                    .init(text: "Life,", start: 6.3, end: 6.7),
                    .init(text: "what", start: 6.8, end: 7.1),
                    .init(text: "time", start: 7.1, end: 7.5),
                    .init(text: "is", start: 7.5, end: 7.7),
                    .init(text: "the", start: 7.7, end: 7.9),
                    .init(text: "train", start: 7.9, end: 8.4),
                    .init(text: "on", start: 8.4, end: 8.65),
                    .init(text: "Friday?", start: 8.65, end: 9.3),
                ]
            ),
            OwnerVoiceCandidate(
                jobId: demoJob, turnIndex: 2, start: 11.0, end: 14.8, day: "2026-12-18",
                words: [
                    .init(text: "Hey", start: 11.0, end: 11.3),
                    .init(text: "Life,", start: 11.3, end: 11.7),
                    .init(text: "add", start: 11.8, end: 12.1),
                    .init(text: "coffee", start: 12.1, end: 12.6),
                    .init(text: "beans", start: 12.6, end: 13.1),
                    .init(text: "to", start: 13.1, end: 13.3),
                    .init(text: "the", start: 13.3, end: 13.5),
                    .init(text: "list.", start: 13.5, end: 14.1),
                ]
            ),
            OwnerVoiceCandidate(
                jobId: demoJob, turnIndex: 3, start: 15.0, end: 18.8, day: "2026-12-17",
                words: [
                    .init(text: "Hey", start: 15.0, end: 15.3),
                    .init(text: "Life,", start: 15.3, end: 15.7),
                    .init(text: "did", start: 15.8, end: 16.05),
                    .init(text: "Sara", start: 16.05, end: 16.5),
                    .init(text: "reply", start: 16.5, end: 17.0),
                    .init(text: "about", start: 17.0, end: 17.4),
                    .init(text: "Sunday?", start: 17.4, end: 18.2),
                ]
            ),
        ]

        var body: some View {
            Group {
                switch state {
                case .thin, .thinNoRecording, .thinNoClips:
                    OwnerVoicePage(
                        demoFixture: .init(
                            status: OwnerVoiceStatus(
                                state: .ready, exemplars: 1, takesRecordings: state == .thin ? nil : false),
                            candidates: state == .thinNoClips ? [] : Self.clips,
                            hasPendant: true,
                            feedbackEnabled: true
                        )
                    )
                    .sheetStack()
                case .unavailable, .noRecording:
                    OwnerVoicePage(
                        demoFixture: .init(
                            status: OwnerVoiceStatus(
                                state: .unavailable, exemplars: 0, takesRecordings: state == .unavailable ? nil : false),
                            candidates: [],
                            hasPendant: false,
                            feedbackEnabled: false
                        )
                    )
                    .sheetStack()
                case .clip:
                    OwnerVoiceClipsSheet(
                        presentation: Self.presentation,
                        initialSession: OwnerVoiceClipSession(clips: Self.clips, initialExemplars: 1),
                        autoplays: false,
                        close: Self.noOp
                    )
                    .sheetStack()
                    .task {
                        ClipAudio.writeTone(job: Self.demoJob, seconds: 25)
                        if let first = Self.clips.first, let timed = first.readAlong, let job = first.jobUUID {
                            let source = ReadAlongSource(
                                audio: .clip(job, from: first.start, to: first.end),
                                text: timed.text,
                                words: timed.timedWords
                            )
                            let played = await playback.play(source, at: 2.35, id: source.playbackID)
                            if played { playback.pause() }
                        }
                    }
                case .end:
                    OwnerVoiceClipsSheet(
                        presentation: Self.presentation,
                        initialSession: OwnerVoiceClipSession(
                            clips: Self.clips,
                            initialExemplars: 4,
                            phase: .finished,
                            index: Self.clips.count,
                            confirmedCount: 3
                        ),
                        autoplays: false,
                        close: Self.noOp
                    )
                    .sheetStack()
                case .endLearning:
                    OwnerVoiceClipsSheet(
                        presentation: Self.presentation,
                        initialSession: OwnerVoiceClipSession(
                            clips: Self.clips,
                            initialExemplars: 2,
                            phase: .finished,
                            index: Self.clips.count,
                            confirmedCount: 1
                        ),
                        autoplays: false,
                        close: Self.noOp
                    )
                    .sheetStack()
                }
            }
            .preferredColorScheme(CatalogView.scheme)
            .onAppear {
                ClipAudio.writeTone(job: Self.demoJob, seconds: 25)
            }
        }

        private static func noOp() { _ = () }

        private static var presentation: OwnerVoiceClipsPresentation {
            OwnerVoiceClipsPresentation(
                clips: clips,
                initialExemplars: 1,
                confirm: { _ in OwnerVoiceConfirmation(state: .added) },
                readStatus: { OwnerVoiceStatus(state: .ready, exemplars: 4) },
                onFinished: { _ in Self.noOp() }
            )
        }
    }
#endif
