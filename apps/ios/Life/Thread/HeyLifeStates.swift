#if DEBUG
    import Glance
    import LifeUI
    import SwiftUI

    /// Debug only (`-heyLifeStates`): every "Hey Life" state over made-up content, as the thread's bubble and as the
    /// Live Activity's Lock Screen layout (on a stand-in platter), for screenshots and his yes on each element.
    /// `-heyLifeActivity <state>` also starts a real Live Activity in that state (`listening`, `answered`, an end's
    /// name…), to see the system's Lock Screen and Dynamic Island draw it.
    struct HeyLifeStates: View {
        static var isSelected: Bool { CommandLine.arguments.contains("-heyLifeStates") }

        private static let start = Date.now
        /// One for the page: a launch ends what an earlier one left, and a view is made again and again.
        private static let outside = HeyLifeLiveActivity()
        private var outside: HeyLifeLiveActivity { Self.outside }

        /// Made-up live words, as the computer previews them.
        private static let liveWords = "remind me to call the test garage about the tyres tomorrow morning"

        static let samples: [(name: String, phase: HeyLifeState.Phase, level: Double?)] =
            [
                ("listening", .listening, 0.7),
                ("transcribing", .transcribing, nil),
                ("answering", .answering(entry: 7, step: "Checking your calendar"), nil),
                ("answered", .answered(entry: 7, firstLine: "Your dentist moved to Thursday at 10."), nil),
                (
                    "entryEnded", .entryEnded(entry: 8, line: "Life couldn’t finish that.", canContinue: true),
                    nil
                ),
            ] + HeyLifeEnd.allCases.map { ("\($0)", .ended($0), nil) }

        /// With live words: the bubble's Send, then what every surface says once his tap sent them.
        static let wordSamples: [(name: String, phase: HeyLifeState.Phase, isSent: Bool)] = [
            ("listeningWords", .listening, false),
            ("transcribingWords", .transcribing, false),
            ("sent", .listening, true),
        ]

        private static func ask(
            _ phase: HeyLifeState.Phase, level: Double?, words: String? = nil, isSent: Bool = false
        ) -> HeyLifeState {
            var ask = HeyLifeState(
                wakes: [.init(start: start, end: start.addingTimeInterval(1))], phase: phase,
                joinsUntil: start.addingTimeInterval(600), level: level, words: words)
            if isSent { ask.sent = words }
            return ask
        }

        var body: some View {
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                    ForEach(Self.wordSamples, id: \.name) { sample in
                        let ask = Self.ask(
                            sample.phase, level: sample.isSent ? nil : 0.7, words: Self.liveWords,
                            isSent: sample.isSent)
                        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                            Text(sample.name).font(.caption.monospaced()).foregroundStyle(Palette.faint)
                            // Once sent, his question row stands for the bubble: only the Lock Screen shows here.
                            if ask.sent == nil {
                                HeyLifeBubble(ask: ask) { debugPrint("heyLifeStates: Send on", sample.name) }
                            }
                            HeyLifeLockScreen(shown: HeyLifePresentation(ask))
                                .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.sheet))
                        }
                    }
                    ForEach(Self.samples, id: \.name) { sample in
                        let ask = Self.ask(sample.phase, level: sample.level)
                        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                            Text(sample.name).font(.caption.monospaced()).foregroundStyle(Palette.faint)
                            // As the thread: his bubble only before an entry; after it, the entry's row shows it.
                            if !ask.hasEntry { HeyLifeBubble(ask: ask) }
                            HeyLifeLockScreen(shown: HeyLifePresentation(ask))
                                .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.sheet))
                        }
                    }
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.bg)
            .task { await startPreviewActivity() }
        }

        private func startPreviewActivity() async {
            guard let at = CommandLine.arguments.firstIndex(of: "-heyLifeActivity"),
                at + 1 < CommandLine.arguments.count,
                let sample = Self.samples.first(where: { $0.name == CommandLine.arguments[at + 1] })
            else { return }
            // One ask, started listening as a wake starts it, then moved to the state asked for.
            var ask = Self.ask(.listening, level: 0.7)
            outside.follow(ask)
            guard sample.phase != .listening else { return }
            do {
                try await Task.sleep(for: .seconds(2))
            } catch {
                return
            }
            (ask.phase, ask.level) = (sample.phase, sample.level)
            outside.follow(ask)
        }
    }
#endif
