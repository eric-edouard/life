import LifeUI
import ServerAPI
import SwiftUI

/// What the Pendant heard last, live: speech without words yet on top, then each passage as a script, newest first, its
/// words at once and its voices as the server works them out. A bounded window: Life's thread answers for anything older.
struct LatestTurnsView: View {
    /// The heading is one of the rows held still: with it in view, new speech pushes the rest down.
    private static let heading = "heading"
    let latest: LatestTurns
    /// Live reachability of the paired computer's voice server (`PendantView.health`).
    var isVoiceServerReachable = true
    var allowsVoiceConfirmation = true
    /// Optional overrides for synthetic poses and previews; live screens use `SyncStore.client`.
    var loadCandidates: (@Sendable ([OwnerVoiceTurnInput]) async throws -> OwnerVoiceExactCandidates)?
    var confirmOwnerVoice: (@MainActor @Sendable (OwnerVoiceCandidate) async throws -> OwnerVoiceConfirmation)?

    @Environment(SyncStore.self) private var sync
    @Environment(LifeReachability.self) private var reachability: LifeReachability?
    @Environment(\.scenePhase) private var scenePhase
    /// Single batched candidate resolver for all visible "Maybe you" rows on this screen.
    @State private var voiceCandidates = OwnerVoiceCandidateBatcher()
    /// Confirmed "Maybe you" turns kept locally so the success line stays visible after cache invalidation.
    @State private var confirmedTurns: Set<OwnerVoiceTurnKey> = []

    private var activePairing: String? {
        if loadCandidates != nil { return sync.pairedServerID ?? "preview" }
        return sync.pairedServerID
    }

    private func ownerGuessTurns(in passages: [LatestTurns.Passage]) -> [OwnerVoiceTurnInput] {
        let pairing = activePairing
        return passages.flatMap { passage in
            passage.lines.compactMap { line in
                guard OwnerVoiceRecovery.canConfirm(speaker: line.speaker),
                    OwnerVoiceRecovery.canConfirmTurn(jobId: passage.jobId, turnIndex: line.turnIndex)
                else { return nil }
                if let pairing,
                    confirmedTurns.contains(
                        OwnerVoiceTurnKey(pairing: pairing, jobId: passage.jobId, turnIndex: line.turnIndex))
                {
                    return nil
                }
                return OwnerVoiceTurnInput(jobId: passage.jobId, turnIndex: line.turnIndex)
            }
        }
    }

    private func resolveCandidates(for guesses: [OwnerVoiceTurnInput]) {
        guard let pairing = activePairing, !guesses.isEmpty else { return }
        if let loadCandidates {
            voiceCandidates.resolve(pairing: pairing, turns: guesses, fetch: loadCandidates)
        } else if sync.path.network != .none, isVoiceServerReachable, let client = sync.client {
            voiceCandidates.resolve(pairing: pairing, turns: guesses) { turns in
                try await client.ownerVoiceExactCandidates(turns: turns)
            }
        }
    }

    private func isConfirmed(jobId: String, turnIndex: Int) -> Bool {
        guard let pairing = activePairing else { return false }
        return confirmedTurns.contains(OwnerVoiceTurnKey(pairing: pairing, jobId: jobId, turnIndex: turnIndex))
    }

    private func finishConfirm(jobId: String, turnIndex: Int, outcome: OwnerVoiceRecovery.ConfirmState) {
        guard let pairing = activePairing else { return }
        if outcome == .added {
            confirmedTurns.insert(OwnerVoiceTurnKey(pairing: pairing, jobId: jobId, turnIndex: turnIndex))
        }
        voiceCandidates.invalidate(pairing: pairing, jobId: jobId, turnIndex: turnIndex)
    }

    var body: some View {
        let passages = latest.passages.filter { !$0.lines.isEmpty }
        let guesses = allowsVoiceConfirmation ? ownerGuessTurns(in: passages) : []
        let isOnline = loadCandidates != nil || (sync.path.network != .none && isVoiceServerReachable)
        let isSyncHealthy = !sync.pull.hasFailed
        let isLifeReachable = reachability.map { !$0.isOutOfReach } ?? true
        let batchID =
            "\(activePairing ?? ""):\(isOnline):\(isSyncHealthy):\(isLifeReachable):\(scenePhase == .active):\(guesses.map { "\($0.jobId)#\($0.turnIndex)" }.joined(separator: ","))"
        LazyVStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            Text("Just heard").font(.header).accessibilityAddTraits(.isHeader).id(Self.heading)
            if latest.wordless.seconds > 0, latest.wordless.blockedBy == nil {
                WordlessRow(audio: latest.wordless).appears(Motion.arrives).id("wordless")
            }
            ForEach(passages) { passage in
                PassageView(
                    passage: passage,
                    candidateFor: { turnIndex in
                        guard let pairing = activePairing else { return nil }
                        return voiceCandidates.candidate(
                            pairing: pairing, jobId: passage.jobId, turnIndex: turnIndex)
                    },
                    isConfirmedFor: { turnIndex in
                        isConfirmed(jobId: passage.jobId, turnIndex: turnIndex)
                    },
                    onConfirmFinished: { turnIndex, outcome in
                        finishConfirm(jobId: passage.jobId, turnIndex: turnIndex, outcome: outcome)
                    },
                    confirmOwnerVoice: confirmOwnerVoice
                )
                .appears(Motion.arrives)
            }
            if !passages.isEmpty || (latest.wordless.seconds == 0 && latest.wordless.blockedBy == nil) {
                Text(
                    passages.isEmpty
                        ? "Words appear here after your computer transcribes speech." : "For anything earlier, ask Life"
                )
                .font(.line).foregroundStyle(Palette.muted).frame(maxWidth: .infinity).id("end")
            }
        }
        .scrollTargetLayout()
        .motion(Motion.rise, value: latest.passages.map(\.id))
        .motion(Motion.rise, value: latest.wordless.seconds > 0)
        .task(id: batchID) {
            resolveCandidates(for: guesses)
        }
        .onAppear {
            resolveCandidates(for: guesses)
        }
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
    let candidateFor: (Int) -> OwnerVoiceCandidate?
    let isConfirmedFor: (Int) -> Bool
    let onConfirmFinished: (Int, OwnerVoiceRecovery.ConfirmState) -> Void
    var confirmOwnerVoice: (@MainActor @Sendable (OwnerVoiceCandidate) async throws -> OwnerVoiceConfirmation)?
    @State private var isMediaOpen = false

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            HStack(spacing: Metrics.Spacing.s) {
                Text(passage.startAt.formatted(date: .omitted, time: .shortened)).font(.monoTime)
                Spacer(minLength: 0)
                listening
            }
            .foregroundStyle(Palette.muted)
            if passage.isMediaStretch && !isMediaOpen {
                Button {
                    Motion.animate(Motion.rise) { isMediaOpen = true }
                } label: {
                    HStack(spacing: Metrics.Spacing.s) {
                        Text(passage.mediaFoldLabel)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: Metrics.tapTarget)
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
            } else {
                // Over every voice, so one getting its name never recolours the others.
                let hues = Face.distinctHues(of: passage.turns.map(\.speaker.voice))
                ForEach(passage.lines) { line in
                    let isOwnerGuess = OwnerVoiceRecovery.canConfirm(speaker: line.speaker)
                    LineView(
                        line: line,
                        hue: hues[line.speaker.voice] ?? Palette.muted,
                        candidate: isOwnerGuess ? candidateFor(line.turnIndex) : nil,
                        isConfirmed: isOwnerGuess && isConfirmedFor(line.turnIndex),
                        confirmOwnerVoice: confirmOwnerVoice,
                        onConfirmFinished: { outcome in onConfirmFinished(line.turnIndex, outcome) }
                    )
                }
            }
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
    let candidate: OwnerVoiceCandidate?
    let isConfirmed: Bool
    var confirmOwnerVoice: (@MainActor @Sendable (OwnerVoiceCandidate) async throws -> OwnerVoiceConfirmation)?
    var onConfirmFinished: ((OwnerVoiceRecovery.ConfirmState) -> Void)?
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
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    words.font(.body15).lineLimit(isFolded ? Self.foldedLines : nil)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityLabel("\(spokenName). \(line.text)")
                    if isFolded {
                        Button("More") { Motion.animate(Motion.rise) { isOpen = true } }
                            .buttonStyle(.plain).font(.lineStrong).foregroundStyle(Palette.muted)
                            .frame(minHeight: Metrics.tapTarget).contentShape(.rect).padding(.vertical, -reach)
                    }
                }
                if isConfirmed {
                    OwnerVoiceAddedLine(
                        topPadding: Metrics.Spacing.s,
                        accessibilityPrefix: "pendant.maybeYou.\(line.turnIndex)"
                    )
                } else if let candidate {
                    OwnerVoiceConfirmControl(
                        candidate: candidate,
                        actionLabel: OwnerVoiceRecovery.actionLabel,
                        topPadding: Metrics.Spacing.s,
                        accessibilityPrefix: "pendant.maybeYou.\(line.turnIndex)",
                        confirmAction: confirmOwnerVoice,
                        onConfirmFinished: onConfirmFinished
                    )
                }
            }
            .padding(.top, Metrics.Spacing.xs)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var words: Text {
        let said = Text(line.text).foregroundStyle(Palette.fg)
        guard let name = line.speaker.displayName else { return said }
        let isGuess = line.speaker.state == .guess
        let lead = Text(name).fontWeight(.semibold).foregroundStyle(isGuess ? Palette.ai : Palette.fg)
        return Text("\(lead)  \(said)")
    }

    private var spokenName: String {
        switch line.speaker.state {
        case .tooShort: "Too short to identify"
        case .pending: "Not identified yet"
        default: line.speaker.displayName ?? "Unknown voice"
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
                Face(name: name, kind: .person, size: Self.size)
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
