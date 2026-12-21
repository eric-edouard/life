#if DEBUG
    import Capture
    import CaptureTypes
    import Incidents
    import LifeReadState
    import LifeUI
    import LifeWire
    import ServerAPI
    import SourceStore
    import SwiftUI
    import Upload

    /// Synthetic screenshot poses for lane 4 owner-voice recovery and readiness (`-ownerVoiceRecoveryDemo <state>`):
    /// `refusalBefore`, `refusalClip`, `refusalAfter`, `maybeYou`, `readinessReady`, `readinessAttention`.
    /// Uses made-up data and a quiet local tone only.
    struct OwnerVoiceRecoveryDemo: View {
        enum State: String {
            case refusalBefore, refusalClip, refusalAfter, maybeYou, readinessReady, readinessAttention
        }

        let state: State

        static var selected: State? {
            CommandLine.arguments.drop { $0 != "-ownerVoiceRecoveryDemo" }.dropFirst().first.flatMap(State.init)
        }

        private static let demoJob = "00000000-0000-4000-8000-000000000099"
        private static let fixedNow = Date(timeIntervalSince1970: 1_797_862_620)

        private static var refusalClip: OwnerVoiceRecoveryClip {
            let built = OwnerVoiceRecoveryClip.buildTimedWords(
                from: [
                    .init(text: "Hey", start: 0.0, end: 0.28),
                    .init(text: "Life,", start: 0.30, end: 0.65),
                    .init(text: "remind", start: 0.72, end: 1.15),
                    .init(text: "me", start: 1.18, end: 1.38),
                    .init(text: "to", start: 1.40, end: 1.56),
                    .init(text: "call", start: 1.58, end: 1.92),
                    .init(text: "the", start: 1.94, end: 2.12),
                    .init(text: "garage", start: 2.15, end: 2.68),
                    .init(text: "before", start: 2.72, end: 3.16),
                    .init(text: "noon.", start: 3.20, end: 3.68),
                ],
                clipStart: 0,
                clipEnd: 4.0
            )
            return OwnerVoiceRecoveryClip(
                jobId: demoJob,
                turnIndex: 0,
                start: 0,
                end: 4.0,
                day: "2026-12-21",
                text: built.text,
                timedWords: built.timedWords
            )
        }

        private static var maybeYouClip: OwnerVoiceRecoveryClip {
            let built = OwnerVoiceRecoveryClip.buildTimedWords(
                from: [
                    .init(text: "Hey", start: 0.0, end: 0.25),
                    .init(text: "Life,", start: 0.28, end: 0.62),
                    .init(text: "remind", start: 0.70, end: 1.10),
                    .init(text: "me", start: 1.12, end: 1.30),
                    .init(text: "to", start: 1.32, end: 1.48),
                    .init(text: "send", start: 1.50, end: 1.84),
                    .init(text: "the", start: 1.86, end: 2.02),
                    .init(text: "contract", start: 2.05, end: 2.60),
                    .init(text: "before", start: 2.65, end: 3.05),
                    .init(text: "four.", start: 3.08, end: 3.55),
                ],
                clipStart: 0,
                clipEnd: 4.0
            )
            return OwnerVoiceRecoveryClip(
                jobId: demoJob,
                turnIndex: 0,
                start: 0,
                end: 4.0,
                day: "2026-12-21",
                text: built.text,
                timedWords: built.timedWords
            )
        }

        var body: some View {
            Group {
                switch state {
                case .refusalBefore:
                    threadPose(controlState: .ready(Self.refusalClip))
                case .refusalClip:
                    threadPose(controlState: .listening(Self.refusalClip))
                case .refusalAfter:
                    threadPose(controlState: .added)
                case .maybeYou:
                    maybeYouPose
                case .readinessReady:
                    readinessPose(isReady: true)
                case .readinessAttention:
                    readinessPose(isReady: false)
                }
            }
            .preferredColorScheme(CatalogView.scheme)
            .onAppear {
                ClipAudio.writeTone(job: Self.demoJob, seconds: 15)
            }
        }

        private func threadPose(controlState: OwnerVoiceRecovery.ConfirmState) -> some View {
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    Text("Today")
                        .font(.threadCaption)
                        .foregroundStyle(Palette.muted)
                        .frame(maxWidth: .infinity)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                        Text("Life couldn’t verify your voice. Say “Hey Life” and repeat the request.")
                            .font(.threadSecondary)
                            .foregroundStyle(Palette.muted)
                            .fixedSize(horizontal: false, vertical: true)
                        OwnerVoiceConfirmControl(
                            jobId: Self.demoJob,
                            turnIndex: 0,
                            actionLabel: "That was me",
                            autoplays: false,
                            accessibilityPrefix: "ownerVoice.refusal",
                            initialState: controlState,
                            loadCandidate: { _, _ in Self.refusalClip },
                            confirmAction: { _ in OwnerVoiceConfirmation(state: .added) }
                        )
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(.horizontal, Metrics.gutter)
                .padding(.vertical, Metrics.Spacing.xl)
                .readingWidth()
            }
            .background(Palette.bg.ignoresSafeArea())
        }

        private var maybeYouPose: some View {
            let maybeYou = LatestTurns.Speaker(.guess, voice: "eli", name: "Eli", isOwner: true, match: 0.57)
            let maybeNadia = LatestTurns.Speaker(.guess, voice: "nadia", name: "Nadia", isOwner: false, match: 0.61)
            let you = LatestTurns.Speaker(.recognized, voice: "eli", name: "Eli", isOwner: true, match: 0.92)
            let latest = LatestTurns(
                passages: [
                    LatestTurns.Passage(
                        jobId: Self.demoJob,
                        startAt: Self.fixedNow.addingTimeInterval(-300),
                        voices: .done,
                        turns: [
                            LatestTurns.Turn(
                                turnIndex: 0,
                                text: "Hey Life, remind me to send the contract before four.",
                                speaker: maybeYou
                            ),
                            LatestTurns.Turn(
                                turnIndex: 1,
                                text: "Are we still taking the nine o’clock ferry?",
                                speaker: maybeNadia
                            ),
                            LatestTurns.Turn(
                                turnIndex: 2,
                                text: "Yes, let’s leave at eight thirty.",
                                speaker: you
                            ),
                        ]
                    )
                ],
                wordless: .init()
            )
            return ScrollView {
                LatestTurnsView(
                    latest: latest,
                    loadCandidate: { jobId, turnIndex in
                        jobId == Self.demoJob && turnIndex == 0 ? Self.maybeYouClip : nil
                    },
                    confirmOwnerVoice: { _ in OwnerVoiceConfirmation(state: .added) }
                )
                .padding(.horizontal, Metrics.gutter)
                .padding(.vertical, Metrics.Spacing.xl)
                .readingWidth()
            }
            .background(Palette.sheet.ignoresSafeArea())
        }

        private func readinessPose(isReady: Bool) -> some View {
            let now = Self.fixedNow
            let readiness =
                isReady
                ? HeyLifeReadiness(
                    observedAt: now,
                    missedWakeTurns: [],
                    wakes: .init(verified: 18, refusedForVoice: 1, windowDays: 7),
                    provider: .init(lastAnswerAt: now.addingTimeInterval(-240), lastFailureAt: nil),
                    voiceServerReachable: true
                )
                : HeyLifeReadiness(
                    observedAt: now,
                    missedWakeTurns: [],
                    wakes: .init(verified: 1, refusedForVoice: 3, windowDays: 7),
                    provider: .init(
                        lastAnswerAt: now.addingTimeInterval(-3600),
                        lastFailureAt: now.addingTimeInterval(-900)
                    ),
                    voiceServerReachable: false
                )
            let model = HeyLifeReadinessModel(
                readiness: readiness,
                isPendantListening: true,
                isInstantFeedbackOn: true,
                now: now,
                timeZone: TimeZone(identifier: "UTC") ?? .current
            )
            return ScrollView {
                VStack(alignment: .leading, spacing: Metrics.gutter) {
                    Text(GlanceCopy.pendant)
                        .font(.profileName)
                        .frame(maxWidth: .infinity)
                    if let model {
                        HeyLifeReadinessCard(model: model)
                    }
                }
                .padding(.horizontal, Metrics.gutter)
                .padding(.vertical, Metrics.Spacing.xl)
                .readingWidth()
            }
            .background(Palette.sheet.ignoresSafeArea())
        }
    }
#endif
