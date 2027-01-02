import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Settings → Privacy → Connected Lives: whose Life can ask his.
struct ConnectedLivesPage: View {
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(ReadStore<ConnectedLives>.self) private var lives
    @Environment(PartyBook.self) private var parties
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let peers = lives.value?.peers
        SettingsPageScaffold(
            title: "Connected Lives", question: peers?.isEmpty == false ? "Whose Life can ask yours?" : nil,
            ask: .privacy
        ) {
            if let peers {
                if peers.isEmpty {
                    LifePicture(name: nil, line: .connecting(.apart)).padding(.top, Metrics.Spacing.l)
                    SettingsAside(
                        text:
                            "When someone close to you has Life too, the two can help each other. Theirs asks when you’re free, yours answers."
                    )
                } else {
                    ForEach(peers) { life in
                        ConnectedLifeRow(
                            life: life, person: life.personRef.flatMap { parties.byRef[$0] },
                            standing: life.standing(now: reachability.now())
                        ) { door.openSettings(.privacy(.connectedLife(life.id)), zoom: .from($0)) }
                    }
                }
                VStack(spacing: Metrics.Spacing.s) {
                    Button("Invite someone") { connect(hasCode: false) }
                        .buttonStyle(.pill(peers.isEmpty ? .filled : .quiet))
                        .accessibilityIdentifier(AID.lifeInvite)
                    Button("I have a code") { connect(hasCode: true) }
                        .buttonStyle(.pill(.quiet))
                        .accessibilityIdentifier(AID.lifeCode)
                }
                .padding(.top, Metrics.Spacing.l)
                .disabled(reachability.isOutOfReach)
            } else {
                ReadWait(state: lives[""])
            }
        }
        .motion(Motion.standard, value: lives.value?.peers)
        .task {
            async let connected: Void = actions.refreshConnectedLives()
            async let people: Void = actions.refreshPeople()
            _ = await (connected, people)
        }
    }

    private func connect(hasCode: Bool) {
        door.open(.settings(.privacySheet(.connectLife(nil, hasCode: hasCode))), zoom: .system)
    }
}

/// A connected Life in the list: who, and how his Life answers them.
private struct ConnectedLifeRow: View {
    let life: ConnectedLife
    let person: Party?
    let standing: String
    let open: (String) -> Void
    @State private var zoomScope = UUID()

    var body: some View {
        let source = zoomID(zoomScope, life.id)
        Button {
            open(source)
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                LifeFace(name: life.name, person: person, size: Metrics.Settings.lifeRowFace)
                SettingsRowWords(title: life.name, detail: standing, isFlagged: false)
                    .frame(maxWidth: .infinity, alignment: .leading)
                RowValue()
            }
            .padding(.vertical, Metrics.Spacing.s)
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: Metrics.Question.pressed))
        .accessibilityIdentifier(AID.connectedLife(life.name))
        .pageZoomSource(source)
    }
}

/// One connected Life in Settings.
struct ConnectedLifePage: View {
    let id: String
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(ReadStore<ConnectedLives>.self) private var lives

    var body: some View {
        let life = lives.value?[id]
        SettingsPageScaffold(title: life.map { "\($0.name)’s Life" } ?? "Connected Lives", ask: .privacy) {
            if let life {
                ConnectedLifeControls(life: life)
            } else if lives.value != nil {
                SettingsAside(text: "This Life is no longer connected.")
            } else {
                ReadWait(state: lives[""])
            }
        }
        .task { await actions.refreshConnectedLives() }
    }
}

/// What two Lives asked each other, newest first.
struct ConnectedLifeHistoryPage: View {
    let id: String
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(ReadStore<ConnectedLives>.self) private var lives
    @Environment(\.calendar) private var calendar

    var body: some View {
        // The list's read has the newest ones already: they stand while the whole history is read.
        let read = lives[id].value ?? lives.value
        let name = read?[id]?.name ?? lives.value?[id]?.name
        SettingsPageScaffold(title: "History", question: name.map { "Between you and \($0)." }, ask: .privacy) {
            if let read, let name {
                let days = days(of: read.questions(with: id))
                if days.isEmpty {
                    SettingsAside(text: "Nothing asked yet.")
                }
                ForEach(days, id: \.day) { day in
                    SettingsGroupTitle(title: day.day, isFirst: day.day == days.first?.day)
                    ForEach(day.questions) { LifeQuestionRow(question: $0, name: name) }
                }
            } else if lives[id].value != nil {
                SettingsAside(text: "This Life is no longer connected.")
            } else {
                ReadWait(state: lives[id])
            }
        }
        .task { await actions.refreshConnectedLives(peer: id) }
    }

    private func days(of questions: [LifeQuestion]) -> [(day: String, questions: [LifeQuestion])] {
        questions.reduce(into: []) { days, question in
            let day = chatDayOf(question.at, now: reachability.now(), calendar: calendar)
            if days.last?.day == day {
                days[days.count - 1].questions.append(question)
            } else {
                days.append((day, [question]))
            }
        }
    }
}

private struct LifeQuestionRow: View {
    let question: LifeQuestion
    let name: String

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text("“\(question.words)”").font(.titleLight).foregroundStyle(Palette.fg)
                Text("\(question.isTheirs ? "\(name)’s Life" : "You") asked at \(SaidWords.time(question.at))")
                    .font(.line).foregroundStyle(Palette.muted)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(end.words).font(.rowTitle).foregroundStyle(end.isAnswer ? Palette.fg : Palette.muted)
                if let by = end.by { Text(by).font(.line).foregroundStyle(Palette.muted) }
            }
        }
        .textSelection(.enabled)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, Metrics.Spacing.m)
        .accessibilityElement(children: .combine)
    }

    private var end: (words: String, by: String?, isAnswer: Bool) {
        switch question.end {
        case .waiting: ("No answer yet", nil, false)
        case .waitingForHim: ("Waiting for you", nil, false)
        case .answered(let words, let byHim):
            (words, !question.isTheirs ? "\(name)’s Life" : byHim ? "You sent this" : "Answered by Life", true)
        case .notShared(let byHim): ("Not shared", byHim ? "You chose this" : nil, false)
        case .notDelivered: ("Not delivered", "\(name)’s Life could not be reached", false)
        }
    }
}

#if DEBUG
    #Preview("Connected Lives") { PrivacyPreview { ConnectedLivesPage() } }
    #Preview("Connected Lives, none, dark") {
        PrivacyPreview(.empty) { ConnectedLivesPage() }.preferredColorScheme(.dark)
    }
    #Preview("A Life") { PrivacyPreview { ConnectedLifePage(id: PrivacySample.maya) } }
    #Preview("A Life, large text") {
        PrivacyPreview { ConnectedLifePage(id: PrivacySample.maya) }.dynamicTypeSize(.accessibility3)
    }
    #Preview("History") { PrivacyPreview { ConnectedLifeHistoryPage(id: PrivacySample.maya) } }
#endif
