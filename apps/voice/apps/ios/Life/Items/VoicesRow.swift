import LifeConnector
import SwiftUI

/// Text-first link row for unnamed voices in the chat thread (`ChatLinkRow`).
/// Tapping opens the full-screen voice naming view (`VoicesFullScreenContent` inside `AskFullScreenView`).
struct VoicesRow: View {
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()

    private var asks: [ThreadAsk] { life.asks.voiceAsks }

    var body: some View {
        if !asks.isEmpty {
            let title = asks.count == 1 ? "Name one voice" : "Name \(asks.count) voices"
            ChatLinkRow(
                title: title,
                marker: .bullet,
                accessibilityID: AID.voicesRow
            ) {
                door?.open(.ask(.voices(selectedRef: asks.first?.ref)), zoomFrom: zoomID(zoomScope))
            }
            .pageZoomSource(zoomID(zoomScope))
        }
    }
}

/// The guessed people as one link row: its tap goes through them one by one, each card as it stands alone.
struct PeopleRow: View {
    let refs: [String]
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var zoomScope = UUID()

    var body: some View {
        let open = refs.filter { life.asks.ask($0)?.isAnswerable == true }
        if !open.isEmpty {
            ChatLinkRow(
                title: open.count == 1 ? "Confirm one person" : "Confirm \(open.count) people",
                marker: .bullet, accessibilityID: AID.peopleRow
            ) {
                door?.open(.ask(.people(open)), zoomFrom: zoomID(zoomScope))
            }
            .pageZoomSource(zoomID(zoomScope))
        }
    }
}

/// Full-screen voice naming experience inside `AskFullScreenView`: plays one short clip at a time, offers Life's
/// suggestion or person search (keyboard never opens unless the user explicitly taps "Someone else" / "Say who it is").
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

    private var asks: [ThreadAsk] { life.asks.voiceAsks }
    private var current: Decision? {
        asks.first { $0.ref == (selectedRef ?? initialRef) }?.check ?? asks.first?.check
    }
    private var action: ActionState<ActionProof> { current.map { life.state(of: .answer(ref: $0.ref)) } ?? .idle }
    private var isRunning: Bool { action.isRunning }

    var body: some View {
        Group {
            if let check = current {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text("Who is this?")
                            .font(.header)
                            .foregroundStyle(Palette.fg)
                        Text(heard(check))
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                    }

                    if let last = life.asks.namedVoice, last.ref != check.ref { lastLine(last) }
                    if hasHeld { heldLine }
                    if !check.clips.isEmpty { moment(check) }

                    let isNaming = life.asks.naming == check.ref
                    if !isNaming,
                        let why = suggestion(check).flatMap({ guess in
                            check.voiceGuesses?.first { $0.person.ref == guess.ref }?.why
                        })
                    {
                        Text(why)
                            .font(.line)
                            .foregroundStyle(Palette.muted)
                    }

                    if isNaming {
                        naming(check)
                    } else {
                        answers(check)
                    }
                    // His last tap that did not go through, until he taps again.
                    if case .failed(let failure, _) = action {
                        Text(failure.line(checking: nil))
                            .font(.line)
                            .foregroundStyle(Palette.flag)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier(AID.askFailure(check.ref))
                    }
                }
                .allowsHitTesting(!isRunning)
                .motion(Motion.standard, value: life.asks.naming)
                .motion(Motion.standard, value: check.ref)
                .onChange(of: check.ref) { previous, _ in
                    clip = 0
                    if life.asks.naming == previous { life.asks.naming = nil }
                    tapped = nil
                }
                // A name picked or typed (the list, or Ask Life's Send) leaves the people: the pill that opened them spins.
                .onChange(of: life.asks.naming) { previous, current in
                    if previous == check.ref, current == nil { tapped = namingPill(check) }
                }
                .onDisappear {
                    if life.asks.naming == check.ref { life.asks.naming = nil }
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
                    Button("Back to chat") { dismiss() }
                        .buttonStyle(.pill(.quiet))
                }
                .padding(.top, Metrics.Spacing.l)
            }
        }
        .onAppear {
            life.asks.registerOpenedAsk(id: presentationID)
            if let ref = current?.ref {
                life.asks.setOpenedAsk(id: presentationID, ref: ref)
            } else {
                life.asks.clearOpenedAsk(id: presentationID)
            }
        }
        .onChange(of: current?.ref) { _, ref in
            if let ref {
                life.asks.setOpenedAsk(id: presentationID, ref: ref)
            } else {
                life.asks.clearOpenedAsk(id: presentationID)
            }
        }
        .onDisappear { life.asks.closeOpenedAsk(id: presentationID) }
    }

    private func heard(_ check: Decision) -> String {
        guard let latest = check.clips.max(by: { ($0.at ?? .distantPast) < ($1.at ?? .distantPast) }),
            let at = latest.at
        else { return "Heard" }
        let zone = calendar.atZone(latest.timeZone).timeZone
        let day =
            calendar.dayOf(at, zone: latest.timeZone) == calendar.dayOf(life.now(), zone: nil)
            ? "today" : at.formatted(Date.FormatStyle(timeZone: zone).weekday(.abbreviated))
        return "Heard " + day + " at " + at.clock(in: zone)
    }

    private var hasHeld: Bool { (life.asks.items.value?.voices ?? []).contains { life.asks.isQueued($0.ref) } }

    /// His answers taken while Life is out of reach, said so he knows they were kept.
    private var heldLine: some View {
        let count = (life.asks.items.value?.voices ?? []).count { life.asks.isQueued($0.ref) }
        return Text("\(count == 1 ? "1 answer" : "\(count) answers"): \(UICopy.queued.lowercased())")
            .font(.line).foregroundStyle(Palette.muted)
    }

    private func lastLine(_ last: ThreadAsks.NamedVoice) -> some View {
        HStack(spacing: 0) {
            Text("\(last.who): named").foregroundStyle(Palette.muted)
            if life.asks.ask(last.ref)?.undoLine != nil {
                Text(" · ").foregroundStyle(Palette.muted)
                // Undo says it is working until Life has taken it back.
                let isUndoing = life.state(of: .answer(ref: last.ref)).isRunning
                Button(isUndoing ? UICopy.undoing : "Undo") {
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

    private func moment(_ check: Decision) -> some View {
        let shown = check.clips[clip % check.clips.count].trimmed()
        return VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            ReadAlong(clip: shown).id("\(check.ref)-\(clip)")
            if check.clips.count > 1 {
                Button("Another moment") { clip += 1 }
                    .font(.line).fontWeight(.semibold).foregroundStyle(Palette.fg)
                    .identified(AID.voicesAnother)
                    .padding(.leading, Metrics.tapTarget + Metrics.Spacing.m)
            }
        }
        .padding(Metrics.Spacing.m)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
    }

    private func answers(_ check: Decision) -> some View {
        let guess = suggestion(check)
        return VStack(spacing: Metrics.Spacing.s) {
            if let guess {
                let name = guess.isOwner ? "me" : String(guess.name.split(separator: " ").first ?? "")
                pill("It’s \(name)", .filled, id: "is-them") {
                    tapped = "is-them"
                    let option = check.options.first { $0.id == "is-them" }
                    let target = life.pairedLife
                    Task { await life.answerNaming(check, option.flatMap(check.answer), who: guess.name, for: target) }
                }
            } else {
                pill("Say who it is", .filled, id: "else") { startNaming(check) }
            }
            // Life's own options, its labels as written, then Skip: two to a line, an odd last one the full width.
            let rest = check.options.filter { $0.id != "is-them" && (guess != nil || $0.id != "this-is") }
            let quiet = rest.map { ($0.label, $0.id) } + [(UICopy.skip, AnswerPills.skip)]
            Grid(horizontalSpacing: Metrics.Spacing.s, verticalSpacing: Metrics.Spacing.s) {
                ForEach(Array(stride(from: 0, to: quiet.count, by: 2)), id: \.self) { i in
                    GridRow {
                        ForEach(quiet[i..<min(i + 2, quiet.count)], id: \.1) { label, id in
                            pill(label, .quiet, id: id) { answer(check, id) }
                                .gridCellColumns(i + 1 == quiet.count ? 2 : 1)
                        }
                    }
                }
            }
        }
    }

    private func answer(_ check: Decision, _ id: String) {
        if id != "this-is", id != AnswerPills.skip { tapped = id }
        switch id {
        case "this-is": startNaming(check)
        case AnswerPills.skip:
            // The next voice without answering this one: it stays until he says who it is.
            let refs = asks.map(\.ref)
            if let i = refs.firstIndex(of: check.ref), i + 1 < refs.count {
                clip = 0
                selectedRef = refs[i + 1]
            } else {
                dismiss()
            }
        default:
            let option = check.options.first { $0.id == id }
            let target = life.pairedLife
            Task { await life.answerNaming(check, option.flatMap(check.answer), who: nil, for: target) }
        }
    }

    private func suggestion(_ check: Decision) -> Party? {
        check.options.contains { $0.id == "is-them" } ? check.suggestedParty : nil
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
                Text(title).font(.heading).lineLimit(1).minimumScaleFactor(0.7)
            }
        }
        .buttonStyle(.pill(isDone ? .done : kind, size: .row, isBusy: isRunning && isMine))
        .opacity(isWaiting ? Metrics.Opacity.dim : 1)
        .animation(Motion.standard, value: isWaiting)
        .identified(AID.voicesAnswer(id))
    }

    /// The pill that opened the people to pick: it spins while the name he picked goes to Life.
    private func namingPill(_ check: Decision) -> String { suggestion(check) == nil ? "else" : "this-is" }

    private func startNaming(_ check: Decision) {
        life.startNaming(check)
    }

    /// The people to pick from; the Ask Life field below is where he types or says the name.
    private func naming(_ check: Decision) -> some View {
        let (suggested, others, newName) = life.asks.namingPeople(for: check, among: life.people.value)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            pill("Back", .quiet, id: "back") { life.asks.naming = nil }
            PersonPickList(
                suggested: suggested, others: others, newName: newName,
                pick: { party in
                    let target = life.pairedLife
                    Task {
                        await life.answerNaming(
                            check, check.answer(naming: .person(party.ref)), who: party.name, for: target)
                    }
                },
                create: { name in
                    let target = life.pairedLife
                    Task { await life.answerNaming(check, check.answer(naming: .name(name)), who: name, for: target) }
                }
            )
        }
    }
}
