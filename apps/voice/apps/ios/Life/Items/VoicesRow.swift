import LifeConnector
import SwiftUI

/// Text-first link row for unnamed voices in the chat thread (`ChatLinkRow`).
/// Tapping opens the full-screen voice naming view (`VoicesFullScreenContent` inside `AskFullScreenView`).
struct VoicesRow: View {
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    private var asks: [ThreadAsk] { life.voiceAsks }

    var body: some View {
        if !asks.isEmpty {
            let title = asks.count == 1 ? "Name one voice" : "Name \(asks.count) voices"
            ChatLinkRow(
                title: title,
                marker: .bullet,
                accessibilityID: AID.voicesRow
            ) { zoomID in
                door?.open(.ask(.voices(selectedRef: asks.first?.ref, sourceID: zoomID)))
            }
        }
    }
}

/// The guessed people as one link row: its tap goes through them one by one, each card as it stands alone.
struct PeopleRow: View {
    let refs: [String]
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    var body: some View {
        let open = refs.filter { life.ask($0)?.isAnswerable == true }
        if !open.isEmpty {
            ChatLinkRow(
                title: open.count == 1 ? "Confirm one person" : "Confirm \(open.count) people",
                marker: .bullet, accessibilityID: AID.peopleRow
            ) { zoomID in
                door?.open(.ask(.people(open, sourceID: zoomID)))
            }
        }
    }
}

/// Full-screen voice naming experience inside `AskFullScreenView`: plays one short clip at a time, offers Life's
/// suggestion or person search (keyboard never opens unless the user explicitly taps "Someone else" / "Say who it is").
struct VoicesFullScreenContent: View {
    var initialRef: String?
    @State private var selectedRef: String?
    @State private var clip = 0
    @Environment(LifeStore.self) private var life
    @Environment(\.calendar) private var calendar
    @Environment(\.closeOverlay) private var closeOverlay

    private var asks: [ThreadAsk] { life.voiceAsks }
    private var current: Check? {
        asks.first { $0.ref == (selectedRef ?? initialRef) }?.check ?? asks.first?.check
    }
    private var isRunning: Bool { current.map { life.state(of: .answer(ref: $0.ref)).isRunning } ?? false }

    var body: some View {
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

                if let last = life.namedVoice, last.ref != check.ref { lastLine(last) }
                if !check.clips.isEmpty { moment(check) }

                let isNaming = life.naming == check.ref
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
            }
            .opacity(isRunning ? Metrics.Opacity.dim : 1)
            .allowsHitTesting(!isRunning)
            .motion(Motion.standard, value: life.naming)
            .motion(Motion.standard, value: check.ref)
            .onChange(of: check.ref) { previous, _ in
                clip = 0
                if life.naming == previous { life.naming = nil }
            }
            .onDisappear {
                if life.naming == check.ref { life.naming = nil }
            }
        } else {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                NoticeBlock(
                    title: "All voices named",
                    message: "Nothing left to name right now.",
                    isSettled: true,
                    mark: .tick
                )
                Button("Back to chat") { closeOverlay() }
                    .buttonStyle(.pill(.quiet))
            }
            .padding(.top, Metrics.Spacing.l)
        }
    }

    private func heard(_ check: Check) -> String {
        guard let latest = check.clips.max(by: { ($0.at ?? .distantPast) < ($1.at ?? .distantPast) }),
            let at = latest.at
        else { return "Heard" }
        let zone = calendar.atZone(latest.timeZone).timeZone
        let day =
            calendar.dayOf(at, zone: latest.timeZone) == calendar.dayOf(life.now(), zone: nil)
            ? "today" : at.formatted(Date.FormatStyle(timeZone: zone).weekday(.abbreviated))
        return "Heard " + day + " at " + at.clock(in: zone)
    }

    private func lastLine(_ last: LifeStore.NamedVoice) -> some View {
        HStack(spacing: 0) {
            Text("\(last.who): named").foregroundStyle(Palette.muted)
            if life.ask(last.ref)?.undoLine != nil {
                Text(" · ").foregroundStyle(Palette.muted)
                Button("Undo") { Task { await life.undo(last.ref) } }
                    .foregroundStyle(Palette.fg)
                    .accessibilityIdentifier(AID.voicesUndo)
            }
        }
        .font(.line)
    }

    private func moment(_ check: Check) -> some View {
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

    private func answers(_ check: Check) -> some View {
        let guess = suggestion(check)
        return VStack(spacing: Metrics.Spacing.s) {
            if let guess {
                let name = guess.isOwner ? "me" : String(guess.name.split(separator: " ").first ?? "")
                pill("It’s \(name)", .filled, id: "is-them") {
                    let option = check.options.first { $0.id == "is-them" }
                    Task { await life.answerNaming(check, option.flatMap(check.answer), who: guess.name) }
                }
            } else {
                pill("Say who it is", .filled, id: "else") { startNaming(check) }
            }
            // Life's own options, its labels as written, then Later: two to a line, an odd last one the full width.
            let rest = check.options.filter { $0.id != "is-them" && (guess != nil || $0.id != "this-is") }
            let quiet = rest.map { ($0.label, $0.id) } + [(UICopy.later, "later")]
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

    private func answer(_ check: Check, _ id: String) {
        switch id {
        case "this-is": startNaming(check)
        case "later": Task { await life.later(check.ref) }
        default:
            let option = check.options.first { $0.id == id }
            Task { await life.answerNaming(check, option.flatMap(check.answer), who: nil) }
        }
    }

    private func suggestion(_ check: Check) -> Party? {
        check.options.contains { $0.id == "is-them" } ? check.suggestedParty : nil
    }

    private func pill(
        _ title: String, _ kind: PillStyle.Kind, id: String, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) { Text(title).font(.heading).lineLimit(1).minimumScaleFactor(0.7) }
            .buttonStyle(.pill(kind, size: .row))
            .identified(AID.voicesAnswer(id))
    }

    private func startNaming(_ check: Check) {
        life.startNaming(check)
    }

    /// The people to pick from; the Ask Life field below is where he types or says the name.
    private func naming(_ check: Check) -> some View {
        let (suggested, others, newName) = life.namingPeople(for: check)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            pill("Back", .quiet, id: "back") { life.naming = nil }
            PersonPickList(
                suggested: suggested, others: others, newName: newName,
                pick: { party in
                    Task { await life.answerNaming(check, check.answer(naming: .person(party.ref)), who: party.name) }
                },
                create: { name in Task { await life.answerNaming(check, check.answer(naming: .name(name)), who: name) }
                }
            )
        }
    }
}
