import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

struct VoicesFullScreenContent: View {
    let presentationID: UUID
    var initialRef: String?
    @State private var selectedRef: String?
    @State private var clip = 0
    /// The answer he tapped last: its pill spins while Life takes it.
    @State private var tapped: String?
    @Environment(LifeStore.self) private var life
    @Environment(\.calendar) private var calendar
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var size

    private var asks: [RequestThreadItem] { life.cards.voiceAsks }
    private var current: RequestForOwner? {
        asks.first { $0.ref == (selectedRef ?? initialRef) }?.decision ?? asks.first?.decision
    }
    private var action: ActionState<ActionProof> { current.map { life.state(of: .answer(ref: $0.ref)) } ?? .idle }
    private var isRunning: Bool { action.isRunning }

    var body: some View {
        Group {
            if let decision = current {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text("Who is this?")
                            .font(.header)
                            .foregroundStyle(Palette.fg)
                        Text(heard(decision))
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                    }

                    if let last = life.cards.namedVoice, last.ref != decision.ref { lastLine(last) }
                    if hasHeld { heldLine }
                    if !decision.clips.isEmpty { moment(decision) }

                    let isNaming = life.cards.naming == decision.ref
                    if !isNaming,
                        let why = suggestion(decision).flatMap({ guess in
                            decision.voiceGuesses?.first { $0.person.ref == guess.ref }?.why
                        })
                    {
                        Text(why)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                    }

                    if isNaming {
                        naming(decision)
                    } else {
                        answers(decision)
                    }
                    // His last tap that did not go through, until he taps again.
                    if case .failed(let failure, _) = action {
                        Text(failure.line(sends: false))
                            .font(.line)
                            .foregroundStyle(Palette.flag)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier(AID.askFailure(decision.ref))
                    }
                }
                .allowsHitTesting(!isRunning)
                .motion(Motion.standard, value: life.cards.naming)
                .motion(Motion.standard, value: decision.ref)
                .onChange(of: decision.ref) { previous, _ in
                    clip = 0
                    if life.cards.naming == previous { life.cards.naming = nil }
                    tapped = nil
                }
                // A name picked or typed (the list, or Ask Life's Send) leaves the people: the pill that opened them spins.
                .onChange(of: life.cards.naming) { previous, current in
                    if previous == decision.ref, current == nil { tapped = namingPill(decision) }
                }
                .onDisappear {
                    if life.cards.naming == decision.ref { life.cards.naming = nil }
                }
            } else {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    if hasHeld { heldLine }
                    NoticeBlock(
                        title: "All voices named",
                        message: "Nothing left to name right now.",
                        isSettled: true,
                        mark: .tick
                    )
                    Button(PhoneCopy.backToChat) { dismiss() }
                        .buttonStyle(.pill(.quiet))
                }
                .padding(.top, Metrics.Spacing.l)
            }
        }
        .onAppear {
            life.cards.registerOpenedAsk(id: presentationID)
            if let ref = current?.ref {
                life.cards.changeOpenedAsk(id: presentationID, .open(ref))
            } else {
                life.cards.changeOpenedAsk(id: presentationID, .clear)
            }
        }
        .onChange(of: current?.ref) { _, ref in
            if let ref {
                life.cards.changeOpenedAsk(id: presentationID, .open(ref))
            } else {
                life.cards.changeOpenedAsk(id: presentationID, .clear)
            }
        }
        .onDisappear { life.cards.closeOpenedAsk(id: presentationID) }
    }

    private func heard(_ decision: RequestForOwner) -> String {
        guard let latest = decision.clips.max(by: { ($0.at ?? .distantPast) < ($1.at ?? .distantPast) }),
            let at = latest.at
        else { return "Heard" }
        let zone = calendar.atZone(latest.timeZone).timeZone
        let day =
            calendar.dayOf(at, zone: latest.timeZone) == calendar.dayOf(life.now(), zone: nil)
            ? "today" : at.formatted(Date.FormatStyle(timeZone: zone).weekday(.abbreviated))
        return "Heard " + day + " at " + at.clock(in: zone)
    }

    private var hasHeld: Bool { (life.cards.read.value?.voices ?? []).contains { life.cards.isQueued($0.ref) } }

    /// His answers taken while Life is out of reach, said so he knows they were kept.
    private var heldLine: some View {
        let count = (life.cards.read.value?.voices ?? []).count { life.cards.isQueued($0.ref) }
        return Text("\(count == 1 ? "1 answer" : "\(count) answers"): \(UICopy.queued.lowercased())")
            .font(.line).foregroundStyle(Palette.muted)
    }

    private func lastLine(_ last: ThreadRequests.NamedVoice) -> some View {
        HStack(spacing: Metrics.Spacing.zero) {
            Text("\(last.who): named").foregroundStyle(Palette.muted)
            if life.cards.ask(last.ref)?.undoLine != nil {
                Text(" · ").foregroundStyle(Palette.muted)
                // Undo says it is working until Life has taken it back.
                let isUndoing = life.state(of: .answer(ref: last.ref)).isRunning
                Button(isUndoing ? UICopy.undoing : GlanceCopy.undo) {
                    let target = life.pairedLife
                    Task { await life.undo(last.ref, for: target) }
                }
                .foregroundStyle(isUndoing ? Palette.muted : Palette.fg)
                .disabled(isUndoing)
                .accessibilityIdentifier(AID.voicesUndo)
            }
        }
        .font(.line)
    }

    private func moment(_ decision: RequestForOwner) -> some View {
        let shown = decision.clips[clip % decision.clips.count].trimmed()
        return VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            ReadAlong(source: .init(shown)).id("\(decision.ref)-\(clip)")
            if decision.clips.count > 1 {
                Button("Another moment") { clip += 1 }
                    .font(.line).fontWeight(.semibold).foregroundStyle(Palette.fg)
                    .identified(AID.voicesAnother)
                    .padding(.leading, Metrics.tapTarget + Metrics.Spacing.m)
            }
        }
        .padding(Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(Palette.tint)
    }

    private func answers(_ decision: RequestForOwner) -> some View {
        let guess = suggestion(decision)
        return VStack(spacing: Metrics.Spacing.s) {
            if let guess, let option = decision.filled {
                pill(option.label, .filled, id: option.id) {
                    tapped = option.id
                    let target = life.pairedLife
                    Task {
                        await life.answerNaming(decision, decision.answer(option), who: guess.name, for: target)
                    }
                }
            } else {
                pill("Say who it is", .filled, id: "else") { startNaming(decision) }
            }
            // Life's own options, its labels as written, then Skip: two to a line, an odd last one the full width.
            let rest = decision.options.filter {
                (guess == nil || $0 != decision.filled) && (guess != nil || $0 != decision.namingOption)
            }
            let quiet = rest.map { ($0.label, $0.id) } + [(UICopy.skip, AnswerPills.skip)]
            PairsOrStack(spacing: Metrics.Spacing.s, isStacked: size.isAccessibilitySize) {
                ForEach(quiet, id: \.1) { label, id in
                    pill(label, .quiet, id: id) { answer(decision, id) }
                }
            }
        }
    }

    private func answer(_ decision: RequestForOwner, _ id: String) {
        if id != decision.namingOption?.id, id != AnswerPills.skip { tapped = id }
        if id == decision.namingOption?.id {
            startNaming(decision)
        } else if id == AnswerPills.skip {
            // The next voice without answering this one: it stays until he says who it is.
            let refs = asks.map(\.ref)
            if let i = refs.firstIndex(of: decision.ref), i + 1 < refs.count {
                clip = 0
                selectedRef = refs[i + 1]
            } else {
                dismiss()
            }
        } else {
            let option = decision.options.first { $0.id == id }
            let target = life.pairedLife
            Task { await life.answerNaming(decision, option.flatMap(decision.answer), who: nil, for: target) }
        }
    }

    private func suggestion(_ decision: RequestForOwner) -> Party? {
        decision.filled?.takes == nil ? decision.suggestedParty : nil
    }

    private func pill(
        _ title: String, _ kind: PillStyle.Kind, id: String, action: @escaping () -> Void
    ) -> some View {
        // The tapped pill spins while Life takes it, then turns done for the moment before the next voice; the others
        // fade and wait.
        let isMine = tapped == id
        let isDone: Bool = if case .succeeded = self.action { isMine } else { false }
        let isWaiting = (isRunning || isDone) && !isMine
        return Button(action: action) {
            HStack(spacing: Metrics.Spacing.s) {
                if isDone { Glyph(.tick, size: 14).accessibilityHidden(true) }
                Text(title).font(.heading).accessibleLineLimit().minimumScaleFactor(0.7)
            }
        }
        .answerPill(kind, isBusy: isRunning && isMine, isDone: isDone, isDimmed: isWaiting)
        .identified(AID.voicesAnswer(id))
    }

    /// The pill that opened the people to pick: it spins while the name he picked goes to Life.
    private func namingPill(_ decision: RequestForOwner) -> String { suggestion(decision) == nil ? "else" : "this-is" }

    private func startNaming(_ decision: RequestForOwner) {
        life.startNaming(decision)
    }

    /// The people to pick from; the Ask Life field below is where he types or says the name.
    private func naming(_ decision: RequestForOwner) -> some View {
        let (suggested, others, newName) = life.cards.namingPeople(for: decision, among: life.people.value)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            pill(GlanceCopy.back, .quiet, id: "back") { life.cards.naming = nil }
            PersonPickList(
                suggested: suggested, others: others, newName: newName,
                pick: { party in
                    let target = life.pairedLife
                    Task {
                        await life.answerNaming(
                            decision, decision.answer(naming: .person(party.ref)), who: party.name, for: target)
                    }
                },
                create: { name in
                    let target = life.pairedLife
                    Task {
                        await life.answerNaming(decision, decision.answer(naming: .name(name)), who: name, for: target)
                    }
                }
            )
        }
    }
}
