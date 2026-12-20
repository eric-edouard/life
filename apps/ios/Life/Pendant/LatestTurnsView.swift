import LifeUI
import ServerAPI
import SwiftUI

/// What the Pendant heard last, live: speech without words yet on top, then each passage as a script, newest first, its
/// words at once and its voices as the server works them out. A bounded window: Life's thread answers for anything older.
struct LatestTurnsView: View {
    /// The heading is one of the rows held still: with it in view, new speech pushes the rest down.
    private static let heading = "heading"
    let latest: LatestTurns

    var body: some View {
        LazyVStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            Text("Just heard").font(.header).accessibilityAddTraits(.isHeader).id(Self.heading)
            if latest.wordless.seconds > 0, latest.wordless.blockedBy == nil {
                WordlessRow(audio: latest.wordless).appears(Motion.arrives).id("wordless")
            }
            ForEach(latest.passages) { passage in PassageView(passage: passage).appears(Motion.arrives) }
            if !latest.passages.isEmpty || (latest.wordless.seconds == 0 && latest.wordless.blockedBy == nil) {
                Text(
                    latest.passages.isEmpty
                        ? "Words appear here after your computer transcribes speech." : "For anything earlier, ask Life"
                )
                .font(.line).foregroundStyle(Palette.muted).frame(maxWidth: .infinity).id("end")
            }
        }
        .scrollTargetLayout()
        .motion(Motion.rise, value: latest.passages.map(\.id))
        .motion(Motion.rise, value: latest.wordless.seconds > 0)
    }
}

/// Speech on its way to words, where its passage will land.
private struct WordlessRow: View {
    let audio: LatestTurns.Wordless

    private var status: Text {
        let duration = Duration.seconds(audio.seconds).heldWords
        if audio.writingSeconds > 0 { return Text("Transcribing · \(duration) of audio left") }
        if audio.queuedSeconds > 0 { return Text("\(duration) of audio waiting for transcription") }
        return Text("Receiving audio · \(duration)")
    }

    var body: some View {
        HStack(spacing: Metrics.Spacing.row) {
            Glyph(.wave).foregroundStyle(Palette.muted).frame(width: Metrics.Chat.headFace)
            Group {
                if audio.writingSeconds > 0 { ShimmerText(text: status) } else { status }
            }
            .font(.body15)
            .monospacedDigit().contentTransition(.numericText())
        }
        .accessibilityIdentifier("pendant.wordless")
    }
}

/// One passage: when, how far its voices got, and who said what.
private struct PassageView: View {
    let passage: LatestTurns.Passage

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            HStack(spacing: Metrics.Spacing.s) {
                Text(passage.startAt.formatted(date: .omitted, time: .shortened)).font(.monoTime)
                Spacer(minLength: 0)
                listening
            }
            .foregroundStyle(Palette.muted)
            // Over every voice, so one getting its name never recolours the others.
            let hues = Face.distinctHues(of: passage.turns.map(\.speaker.voice))
            ForEach(passage.lines) { line in LineView(line: line, hue: hues[line.speaker.voice] ?? Palette.muted) }
        }
        .motion(Motion.standard, value: passage)
    }

    /// Said once for the passage: the server listens to all its voices together.
    @ViewBuilder private var listening: some View {
        switch passage.voices {
        case .waiting: Text("Waiting to identify").font(.line).appears(Motion.replaces)
        case .identifying:
            ShimmerText(text: Text("Identifying voices")).font(.line).appears(Motion.replaces)
        case .off: Text("Voices aren’t identified").font(.line).appears(Motion.replaces)
        case .done, .unknown: EmptyView()
        }
    }
}

/// What one voice said in a row, its name leading into it as in a script. A voice without a name has no label: its disc
/// keeps its colour each time it speaks.
private struct LineView: View {
    let line: LatestTurns.Turn
    /// Its voice's own in this passage, for a voice without a name.
    let hue: Color
    @State private var isOpen = false
    @Environment(\.dynamicTypeSize) private var typeSize

    /// Longer than this is folded: a monologue never pushes the rest away.
    private static let foldsPast = 280
    private static let foldedLines = 5

    private var isFolded: Bool { line.text.count > Self.foldsPast && !isOpen }

    /// How far More's tap area runs past its word, above and below, so the script keeps its rhythm.
    private var reach: CGFloat {
        max(0, (Metrics.tapTarget - TypeStep.lineStrong.uiFont(at: typeSize).lineHeight) / 2)
    }

    var body: some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.row) {
            VoiceFace(speaker: line.speaker, hue: hue)
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                words.font(.body15).lineLimit(isFolded ? Self.foldedLines : nil)
                    .fixedSize(horizontal: false, vertical: true)
                if isFolded {
                    Button("More") { Motion.animate(Motion.rise) { isOpen = true } }
                        .buttonStyle(.plain).font(.lineStrong).foregroundStyle(Palette.muted)
                        .frame(minHeight: Metrics.tapTarget).contentShape(.rect).padding(.vertical, -reach)
                }
            }
            .padding(.top, Metrics.Spacing.xs)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(spokenName). \(line.text)")
    }

    private var words: Text {
        let said = Text(line.text).foregroundStyle(Palette.fg)
        guard let name else { return said }
        let isGuess = line.speaker.state == .guess
        let lead = Text(name).fontWeight(.semibold).foregroundStyle(isGuess ? Palette.ai : Palette.fg)
        guard isGuess, let match = line.speaker.match else { return Text("\(lead)  \(said)") }
        let percent = Text(match.formatted(.percent.precision(.fractionLength(0)))).foregroundStyle(Palette.ai)
        return Text("\(lead) \(percent)  \(said)")
    }

    private var name: String? {
        switch line.speaker.state {
        case .named, .recognized: line.speaker.isOwner ? "You" : line.speaker.name
        case .guess: line.speaker.isOwner ? "Maybe you" : line.speaker.name.map { "Maybe \($0)" }
        case .pending, .unmatched, .tooShort, .unknown: nil
        }
    }

    private var spokenName: String {
        switch line.speaker.state {
        case .tooShort: "Too short to identify"
        case .pending: "Not identified yet"
        default: name ?? "Unknown voice"
        }
    }
}

/// Who spoke: their face, landing with a small pop the moment the voice is known, else a person in the voice's own colour.
private struct VoiceFace: View {
    let speaker: LatestTurns.Speaker
    let hue: Color
    private static let size = Metrics.Chat.headFace

    var body: some View {
        ZStack {
            if let name = speaker.name {
                Face(name: name, size: Self.size)
                    .opacity(speaker.state == .guess ? Metrics.Opacity.pending : 1).appears(Motion.lands)
            } else {
                let hue = speaker.state == .pending ? Palette.muted : hue
                Circle().fill(hue.opacity(Metrics.Opacity.wash))
                    .overlay { Glyph(.person, size: Self.size / 2).foregroundStyle(hue) }
            }
        }
        .frame(width: Self.size, height: Self.size)
        .accessibilityHidden(true)
    }
}
