#if DEBUG
    import LifeUI
    import ServerAPI
    import SwiftUI

    /// Synthetic screenshot poses for owner-voice teaching (`-ownerVoiceDemo <state>`):
    /// `thin`, `clip`, `refusal`, `end`, `endLearning`, `unavailable`. Uses made-up clips and a quiet local tone only.
    struct OwnerVoiceDemo: View {
        enum State: String {
            case thin, clip, refusal, end, endLearning, unavailable
        }

        let state: State

        static var selected: State? {
            CommandLine.arguments.drop { $0 != "-ownerVoiceDemo" }.dropFirst().first.flatMap(State.init)
        }

        private static let demoJob = "00000000-0000-4000-8000-000000000042"

        private static let clips: [OwnerVoiceCandidate] = [
            OwnerVoiceCandidate(jobId: demoJob, turnIndex: 0, start: 0, end: 4.2, day: "2026-12-20"),
            OwnerVoiceCandidate(jobId: demoJob, turnIndex: 1, start: 5.0, end: 9.1, day: "2026-12-19"),
            OwnerVoiceCandidate(jobId: demoJob, turnIndex: 2, start: 10.0, end: 14.5, day: "2026-12-18"),
            OwnerVoiceCandidate(jobId: demoJob, turnIndex: 3, start: 15.0, end: 18.8, day: "2026-12-17"),
        ]

        var body: some View {
            Group {
                switch state {
                case .thin:
                    OwnerVoicePage(
                        demoFixture: .init(
                            status: OwnerVoiceStatus(state: .ready, exemplars: 1),
                            candidates: Self.clips,
                            hasPendant: true,
                            feedbackEnabled: true
                        )
                    )
                    .sheetStack()
                case .unavailable:
                    OwnerVoicePage(
                        demoFixture: .init(
                            status: OwnerVoiceStatus(state: .unavailable, exemplars: 0),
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
                case .refusal:
                    OwnerVoiceClipsSheet(
                        presentation: Self.presentation,
                        initialSession: OwnerVoiceClipSession(
                            clips: Self.clips,
                            initialExemplars: 1,
                            phase: .refused(OwnerVoiceConfirmation.plainWords(for: "overlap")),
                            index: 1,
                            confirmedCount: 1
                        ),
                        autoplays: false,
                        close: Self.noOp
                    )
                    .sheetStack()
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
