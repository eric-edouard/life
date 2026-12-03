import LifeConnector
import SwiftUI

/// Text-first link row for unnamed voices in the chat thread (`ChatLinkRow`).
/// Tapping opens the full-screen voice naming view (`VoicesFullScreenContent` inside `AskFullScreenView`).
struct VoicesRow: View {
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?

    private var asks: [ThreadAsk] { life.voiceAsks }
    private var sourceID: String { "ask.\(OpeningScreen.voices)" }

    var body: some View {
        if !asks.isEmpty {
            let title = asks.count == 1 ? "Name one voice" : "Name \(asks.count) voices"
            ChatLinkRow(
                title: title,
                summary: "Voices heard in your recent conversations",
                statusLine: "From your conversations",
                marker: .bullet,
                sourceID: sourceID,
                accessibilityID: AID.voicesRow
            ) {
                door?.open(.ask(.voices(selectedRef: asks.first?.ref, sourceID: sourceID)))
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
    @State private var isNaming = false
    @Environment(LifeStore.self) private var life
    @Environment(\.calendar) private var calendar
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.dismiss) private var dismiss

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
            .motion(Motion.standard, value: isNaming)
            .motion(Motion.standard, value: check.ref)
            .onChange(of: check.ref) { previous, _ in
                clip = 0
                isNaming = false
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
                Button("Back to chat") { dismiss() }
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
                    Task { await life.answerVoice(check, option.flatMap(check.answer), who: guess.name) }
                }
            } else {
                pill("Say who it is", .filled, id: "else") { startNaming(check) }
            }
            PillRow {
                if guess != nil { pill("Someone else", .quiet, id: "else") { startNaming(check) } }
                pill("Not a person", .quiet, id: "media") {
                    Task { await life.answerVoice(check, check.answerMedia, who: nil) }
                }
                pill(UICopy.later, .quiet, id: "later") { Task { await life.later(check.ref) } }
            }
        }
    }

    private func suggestion(_ check: Check) -> Party? {
        check.options.contains { $0.id == "is-them" } ? check.suggestedParty : nil
    }

    private func pill(
        _ title: String, _ kind: PillStyle.Kind, id: String, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) { Text(title).font(.heading).minimumScaleFactor(0.8) }
            .buttonStyle(.pill(kind, size: .row))
            .identified(AID.voicesAnswer(id))
    }

    private func startNaming(_ check: Check) {
        life.namingWords = ""
        life.naming = check.ref
        isNaming = true
        Task { await life.refreshPeople() }
    }

    private func naming(_ check: Check) -> some View {
        let typed = life.namingWords.trimmingCharacters(in: .whitespaces)
        let matches = life.namingMatches
        return VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Field(
                prompt: "Type or say their name",
                text: Binding(get: { life.namingWords }, set: { life.namingWords = $0 })
            )
            .onSubmit {
                Task { await life.nameTyped() }
            }
            .submitLabel(.done)

            ForEach(matches, id: \.ref) { party in
                person(party.name, id: party.ref, face: Face(party: party, size: Metrics.disc)) {
                    Task { await life.answerVoice(check, check.answer(naming: .person(party.ref)), who: party.name) }
                }
            }
            if !typed.isEmpty,
                !matches.contains(where: { $0.name.localizedCaseInsensitiveCompare(typed) == .orderedSame })
            {
                person(typed, id: "new", face: Glyph(.person, size: 18), note: "new person") {
                    Task {
                        await life.answerVoice(check, check.answer(naming: .name(typed)), who: typed)
                    }
                }
            }
            PillRow {
                pill("Back", .quiet, id: "back") {
                    isNaming = false
                    life.naming = nil
                }
                pill("Leave unnamed", .quiet, id: "unnamed") {
                    Task { await life.answerVoice(check, check.answerDontName, who: nil) }
                }
            }
        }
    }

    private func person(
        _ name: String, id: String, face: some View, note: String? = nil, pick: @escaping () -> Void
    ) -> some View {
        Button(action: pick) {
            HStack(spacing: Metrics.Spacing.m) {
                face
                    .frame(width: Metrics.disc, height: Metrics.disc)
                    .background(Palette.fg.opacity(Metrics.Opacity.wash), in: .circle)
                Text(name).font(.bodyStrong).fontWeight(.semibold).lineLimit(typeSize > .large ? nil : 1)
                Spacer(minLength: 0)
                if let note { Text(note).font(.line).foregroundStyle(Palette.muted) }
            }
            .padding(.horizontal, Metrics.Spacing.m)
            .padding(.vertical, Metrics.Spacing.xs)
            .frame(minHeight: Metrics.tapTarget)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.pill))
            .contentShape(.rect(cornerRadius: Metrics.Radius.pill))
        }
        .buttonStyle(.plain)
        .identified(AID.voicesPerson(id))
    }
}
