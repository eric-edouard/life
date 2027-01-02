#if DEBUG
    import Capture
    import CaptureTypes
    import Incidents
    import LifeNavigation
    import LifeReadState
    import LifeUI
    import LifeWire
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
        enum State: String {
            case live, settled, away, awayLow, low, localPaused, catchingUp, omi, omiAway, change
            case elsewhereRecording, elsewherePaused, elsewhereOld, elsewhereAway, elsewhereNoPendant
            case macElsewhere, elsewhereButton, elsewhereSettings, elsewherePendantSettings
            case elsewhereSetup, free, newPhone, newPhoneCode, newPhonePaired
        }

        let state: State
        @SwiftUI.State private var step = 0
        @Environment(OnboardingStore.self) private var onboarding

        static var selected: State? {
            argument("-pendantDemo").flatMap(State.init)
        }

        private static func argument(_ name: String) -> String? {
            CommandLine.arguments.drop { $0 != name }.dropFirst().first
        }

        var body: some View {
            switch state {
            case .live, .settled, .away, .awayLow, .low, .localPaused, .catchingUp, .omi, .omiAway:
                PageRouter(path: .constant([OutsideThreadDoor.Shown]())) {
                    CapturePendantScreen(capture: facts, latest: latest, journey: journey, actions: .demo)
                }
                .environment(seededSettings(heyLife: true))
                .environment(OutsideThreadDoor())
                .task { if state == .live { await play() } }
            case .change:
                PageRouter(path: .constant([OutsideThreadDoor.Shown]())) { PendantChangePage() }
                    .environment(reportedStore(viewer: .iphone, recording: "recording", age: 60, isAway: false))
                    .environment(OutsideThreadDoor())
            case .elsewhereRecording:
                reportedPage(
                    viewer: .iphone, recording: "recording", age: 60, isAway: false, noPendant: false, heyLife: true)
            case .elsewherePaused:
                reportedPage(
                    viewer: .iphone, recording: "paused", age: 60, isAway: false, noPendant: false, heyLife: true)
            case .elsewhereOld:
                reportedPage(
                    viewer: .iphone, recording: "recording", age: 25 * 3600,
                    isAway: false, noPendant: false, heyLife: true)
            case .elsewhereAway:
                reportedPage(
                    viewer: .iphone, recording: "recording", age: 120, isAway: true, noPendant: false, heyLife: false)
            case .elsewhereNoPendant:
                reportedPage(
                    viewer: .iphone, recording: "recording", age: 60, isAway: false, noPendant: true, heyLife: true)
            case .macElsewhere:
                reportedPage(
                    viewer: .mac, recording: "recording", age: 60, isAway: false, noPendant: false, heyLife: true
                )
                .environment(\.readingWidth, Metrics.desktopReadingWidth)
            case .elsewhereButton:
                PageRouter(path: .constant([OutsideThreadDoor.Shown]())) {
                    Color(Palette.bg).ignoresSafeArea()
                        .navigationBarTitleDisplayMode(.inline)
                        .toolbar {
                            ToolbarItem(placement: .topBarLeading) { SettingsButton(scope: "demo") }
                            ToolbarItem(placement: .topBarTrailing) { PendantButton(scope: "demo") }
                        }
                }
                .environment(reportedStore(viewer: .iphone, recording: "recording", age: 60, isAway: false))
                .environment(OutsideThreadDoor())
            case .elsewhereSettings:
                PageRouter(path: .constant([OutsideThreadDoor.Shown]())) {
                    SettingsHome()
                }
                .environment(reportedStore(viewer: .iphone, recording: "recording", age: 60, isAway: false))
                .environment(OutsideThreadDoor())
                .onAppear { onboarding.setNoPendant(false, writesToLife: false) }
            case .elsewherePendantSettings:
                PageRouter(path: .constant([OutsideThreadDoor.Shown]())) {
                    PendantLightPage()
                }
                .environment(seededSettings(heyLife: true))
                .environment(reportedStore(viewer: .iphone, recording: "recording", age: 60, isAway: false))
                .environment(OutsideThreadDoor())
                .onAppear { onboarding.setNoPendant(false, writesToLife: false) }
            case .elsewhereSetup:
                DayPendantPage(isLit: true) { _ in }
                    .environment(reportedStore(viewer: .iphone, recording: "recording", age: 60, isAway: false))
                    .background(Palette.bg.ignoresSafeArea())
                    .onAppear { onboarding.setNoPendant(false, writesToLife: false) }
            case .free:
                ScrollView {
                    FreePendant(kind: nil, elsewhere: nil, canPairAnother: true) { _ in /* made up */ }.padding(
                        Metrics.gutter)
                }
                .background(Palette.bg.ignoresSafeArea())
            case .newPhone: NewPhoneSample(ends: nil)
            case .newPhoneCode: NewPhoneSample(ends: 200)
            case .newPhonePaired: NewPhoneSample(ends: 200, said: #","usedPairingExpiresAt":"2027-01-15T08:03:20Z""#)
            }
        }

        private func seededSettings(heyLife: Bool) -> ReadStore<SettingsView> {
            let store = ReadStore<SettingsView>(generation: PairingGeneration())
            if heyLife,
                let view = AreaSample.view(
                    ["voice.heyLife": "true"], unknown: [], cloudStep: "done", nightlyReport: "null", needs: "nothing")
            {
                store.apply(.succeeded(view, .now))
            }
            return store
        }

        private func reportedStore(
            viewer: ReportedPendant.Viewer, recording: String, age: Double, isAway: Bool
        ) -> ReportedPendantStore {
            let now = Date.now
            let report = ReportedPendant(
                batteryPercent: 82, charging: "unverified", connection: "ready",
                isAskingPhone: viewer == .mac ? nil : false,
                knownAt: now.addingTimeInterval(-age), linkedPlatform: .ios,
                recording: recording, recordingKnownAt: now.addingTimeInterval(-age))
            let reports = PendantReports(
                report: report, isHostAway: isAway, error: isAway ? .unreachable : nil)
            return ReportedPendantStore(viewer: viewer, reports: reports, now: now)
        }

        private func reportedPage(
            viewer: ReportedPendant.Viewer, recording: String, age: Double, isAway: Bool, noPendant: Bool,
            heyLife: Bool
        ) -> some View {
            PageRouter(path: .constant([OutsideThreadDoor.Shown]())) {
                ReportedPendantView(latest: latest, isPreview: true)
            }
            .environment(seededSettings(heyLife: heyLife))
            .environment(reportedStore(viewer: viewer, recording: recording, age: age, isAway: isAway))
            .environment(OutsideThreadDoor())
            .onAppear {
                if onboarding.record.hasNoPendant != noPendant {
                    onboarding.setNoPendant(noPendant, writesToLife: false)
                }
            }
        }

        private func play() async {
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(Self.beat)) } catch { return }
                step = (step + 1) % Self.steps
            }
        }

        private static let beat = 2.5
        private static let steps = 9

        private var isAway: Bool { state == .away || state == .awayLow || state == .omiAway }

        private var facts: CaptureFacts {
            let now = Date.now
            let seen = isAway ? now.addingTimeInterval(-2_400) : now
            var status = CaptureStatus()
            status.connection = isAway ? .disconnected(UUID(), .linkLost(nil)) : .ready(UUID())
            status.recording =
                isAway
                ? .unknown : state == .localPaused ? .paused(confirmedAt: seen) : .recording(confirmedAt: seen)
            status.lastKnownRecording = Observed(state == .localPaused ? .paused : .recording, at: seen)
            status.batteryPercent = Observed(state == .low || state == .awayLow ? 12 : 82, at: seen)
            (status.lastContact, status.lastReply) = (seen, seen)
            // An Omi between syncs: let go of, its audio here.
            if state == .omi { (status.connection, status.sync) = (.resting(UUID()), .caughtUp(at: seen)) }
            var catchUp = CatchUpProgress()
            if state == .catchingUp {
                status.sync = .downloading(DrainProgress(expected: 3_400, received: 2_300, settled: 2_176))
                for (ago, left) in [(120.0, 3_400.0), (60, 2_900), (0, 2_400)] {
                    catchUp.observe(left, at: now.addingTimeInterval(-ago))
                }
            }
            return CaptureFacts(
                status: status, context: CaptureContext(hasKnownPendant: true, connectionSince: seen),
                recordingSince: now.addingTimeInterval(-11_520), batteryLife: BatteryLife(recording: 6),
                pairedKind: state == .omi || state == .omiAway ? .omi : .limitless, catchUp: catchUp)
        }

        private var journey: SoundJourney {
            let pendant: (UInt64, Duration) = state == .live && step == 0 ? (90, .seconds(190)) : (0, .zero)
            let phone: Duration = state == .live && step == 1 ? .seconds(170) : .zero
            return SoundJourney(
                held: whatIsNotOnTheMac(
                    backlog: isAway
                        ? nil : Observed(Backlog(pages: pendant.0, estimatedDuration: pendant.1), at: .now),
                    uploads: UploadStatus(
                        unsent: isAway ? .seconds(1_260) : phone, sentThrough: .now, heardThrough: .now),
                    now: .now),
                wordless: latest.wordless, isPaired: true, isComputerAway: isAway, now: .now)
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
