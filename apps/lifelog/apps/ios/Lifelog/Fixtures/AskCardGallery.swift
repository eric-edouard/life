#if DEBUG
    import LifeConnector
    import Library
    import SwiftUI

    /// A comparison of the three proposed layouts, not a new production card or a Life client.
    func askCardGallery() -> some View { AskCardGallery() }

    private enum Direction: String, CaseIterable {
        case a, b, c

        var title: String {
            switch self {
            case .a: "A · Decision first"
            case .b: "B · Evidence in hand"
            case .c: "C · Read it naturally"
            }
        }

        var gap: CGFloat {
            switch self {
            case .a: Metrics.Spacing.m
            case .b: Metrics.Spacing.l
            case .c: Metrics.Spacing.xl
            }
        }
    }

    private struct GalleryData: Decodable {
        struct Scene: Decodable, Identifiable {
            let id: String
            let label: String
            let key: String
            let state: String
            let arrival: Bool?
        }

        struct Fixture: Decodable {
            struct Need: Decodable {
                let kind: String
                let holder, bank, number, scheme, currency, label, text, name, url, vendor, address, place, what,
                    source: String?
                let start, end: Date?
                let value, estimateUsd, maxUsd: Double?
                let copy: Bool?
                let reminders: [Int]?
                let steps: [Check.Need.AccessStep]?
            }

            struct Choice: Decodable {
                let text: String
                let sub: String
                let best: Bool?
            }

            let card: Check
            let drafts: [Check]
            let edited, shortened, deleted: Check?
            let needs: [Need]
            let mark: String
            let who, due, clip, guess: String?
            let binary, outside: Bool?
            let people: [Party]?
            let choices: [Choice]?

            var icon: Glyph.Mark {
                switch mark {
                case "bubble": .bubble
                case "card": .card
                case "cal": .calendar
                case "pin": .pin
                case "check": .tick
                case "person": .person
                case "speak": .wave
                case "open": .open
                default: .doc
                }
            }

            var face: ItemFace? {
                who.map { .initial($0.split(separator: " ").prefix(2).compactMap(\.first).map(String.init).joined()) }
            }
            var line: String { [who, due].compactMap { $0 }.joined(separator: " · ") }
        }

        let fixtures: [String: Fixture]
        let scenes: [Scene]

        static let sample: Self = {
            do {
                let data = try LibraryStore.feedDecoder.decode(Self.self, from: Data(askGalleryFixtureJSON.utf8))
                precondition(Set(data.scenes.map(\.id)).count == data.scenes.count)
                precondition(data.scenes.allSatisfy { data.fixtures[$0.key] != nil })
                return data
            } catch {
                preconditionFailure("Ask comparison fixtures: \(error)")
            }
        }()
    }

    private func launchValue(_ key: String) -> String? {
        CommandLine.arguments.drop { $0 != key }.dropFirst().first
    }

    private struct AskCardGallery: View {
        @State private var direction = Direction(rawValue: launchValue("-askDirection") ?? "") ?? .a
        @State private var sceneID = launchValue("-askScene") ?? "arrival"
        @State private var light = launchValue("-askTheme") == "light"
        @State private var glow = false
        @State private var pictures = PictureCache(directory: .temporaryDirectory)
        private let data = GalleryData.sample

        private static var previewCalendar: Calendar {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = TimeZone(secondsFromGMT: 7 * 3600) ?? .gmt
            return calendar
        }

        var body: some View {
            let scene = data.scenes.first { $0.id == sceneID } ?? data.scenes[0]
            VStack(spacing: Metrics.Spacing.s) {
                if !CommandLine.arguments.contains("-askCapture") {
                    HStack {
                        Menu {
                            ForEach(Direction.allCases, id: \.self) { value in
                                Button(value.title) { direction = value }
                            }
                        } label: {
                            Label(direction.title, systemImage: "chevron.down").font(.lineStrong)
                                .frame(minHeight: Metrics.tapTarget)
                        }
                        Spacer()
                        Button(light ? "Light" : "Dark") { light.toggle() }
                            .buttonStyle(.pill(.quiet, size: .compact))
                            .fixedSize()
                        Button {
                            glow.toggle()
                        } label: {
                            Image(systemName: glow ? "sun.max.fill" : "sun.max")
                                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        }
                        .accessibilityLabel("Edge glow")
                        .accessibilityAddTraits(glow ? .isSelected : [])
                    }
                    Menu {
                        ForEach(data.scenes) { value in Button(value.label) { sceneID = value.id } }
                    } label: {
                        HStack {
                            Text(scene.label).font(.lineStrong)
                            Spacer()
                            Glyph(.fold)
                        }
                        .frame(minHeight: Metrics.tapTarget)
                    }
                }
                GalleryThread(scene: scene, direction: direction, glow: glow)
                    .id(scene.id)
            }
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(maxWidth: Metrics.phoneWidth + Metrics.Spacing.xl)
            .frame(maxWidth: .infinity)
            .background(Palette.bg.ignoresSafeArea())
            .foregroundStyle(Palette.fg)
            .font(.body15)
            .preferredColorScheme(light ? .light : .dark)
            .environment(pictures)
            .environment(\.calendar, Self.previewCalendar)
            .environment(\.openURL, OpenURLAction { _ in .handled })
        }
    }

    private let receipts = [
        "sent": "Sent to Mira Vale", "sent-final": "Sent", "batch-sent": "Both invitations sent",
        "deleted": "Deleted for both of you", "uncertain": "Send unconfirmed · do not resend",
        "partial": "1 sent · 1 not sent", "later": "Later · tomorrow 9:00", "skipped": "Skipped",
        "queued": "Queued · goes when you’re back", "queue-conflict": "Not sent · Mira wrote since",
        "underway": "About 10 min left", "stopped": "Stopped", "waiting": "Waiting on the studio · Monday",
        "outdated": "Replaced · the visit moved to Sunday", "settled": "Done",
        "calendar-done": "In your calendar · Sat, 10:00", "seen": "Payment found · 85 EUR",
        "rated": "Thanks", "away": "Sent to Mira Vale", "already": "Already answered",
    ]

    private let errors = [
        "failed": "It did not go. Nothing was sent. You can tap Send again.",
        "action-failed": "Nothing was changed. Try again when ready.",
        "stale": "Mira wrote since. This draft cannot be sent.",
        "contested": "Another draft for this chat needs an answer first.",
        "stalled": "The search stopped responding. No results yet.",
        "not-found": "No matching payment yet. Life will look again.",
        "cancelled": "Cancelled before sending. Nothing went out.",
        "queue-conflict": "Mira wrote since. Life dropped the queued send; nothing went out.",
        "delete-failed": "Life could not confirm deletion. The message may still be visible.",
    ]

    private let foldedStates: Set<String> = [
        "later", "skipped", "stopped", "waiting", "outdated", "settled", "calendar-done", "seen", "rated", "already",
    ]
    private let listStates: Set<String> = ["list", "multi", "long", "opening", "empty-list"]
    private let sentStates: Set<String> = [
        "sent", "sent-final", "delete", "deleting", "deleted", "delete-failed", "away", "already", "rating",
        "batch-sent",
    ]
    private let successfulStates: Set<String> = [
        "sent", "sent-final", "batch-sent", "settled", "calendar-done", "seen", "deleted", "away",
    ]
    private let listKeys = ["fix", "message", "payment", "task", "event", "plan", "voice", "choice", "ending"]
    private let longKeys = [
        "qr", "search", "call", "name", "same", "organization", "newmatter", "clip", "link", "batch", "mail",
    ]

    private struct GalleryThread: View {
        let scene: GalleryData.Scene
        let direction: Direction
        let glow: Bool
        @State private var state: String
        @State private var opened: Set<String>
        @State private var rows: [String: String] = [:]
        @State private var words = ""
        @State private var lastWords = "I signed it this morning."
        @State private var activeKey: String
        private let fixtures = GalleryData.sample.fixtures

        init(scene: GalleryData.Scene, direction: Direction, glow: Bool) {
            self.scene = scene
            self.direction = direction
            self.glow = glow
            _state = State(initialValue: scene.state)
            _opened = State(initialValue: scene.state == "multi" ? ["message", "payment"] : [])
            _activeKey = State(initialValue: scene.key)
        }

        private var fixture: GalleryData.Fixture { fixture(for: activeKey) }
        private func fixture(for key: String) -> GalleryData.Fixture {
            guard let fixture = fixtures[key] else { preconditionFailure("Unknown fictional card: \(key)") }
            return fixture
        }
        private var keys: [String] {
            if state == "opening" { return Array(listKeys.prefix(4)) }
            return state == "long" ? listKeys + longKeys : listKeys
        }
        private var count: Int {
            if listStates.contains(state) {
                return state == "empty-list"
                    ? 0
                    : (state == "long" ? listKeys.count + longKeys.count : listKeys.count)
                        - rows.values.filter { receipts[$0] != nil }.count
            }
            return ["empty", "notice", "arrival-held", "rating", "delete", "deleting", "delete-failed"].contains(state)
                || receipts[state] != nil ? 0 : 1
        }
        private var telling: Bool { ["tell", "telling"].contains(rows[activeKey] ?? state) }

        var body: some View {
            VStack(spacing: Metrics.Spacing.m) {
                if state != "notification" {
                    HStack {
                        Button {
                            state = count == 0 ? "empty-list" : "list"; opened = []
                        } label: {
                            Text("\(count)").font(.bodyStrong).dynamicTypeSize(...DynamicTypeSize.xxxLarge).frame(
                                width: Metrics.tapTarget, height: Metrics.tapTarget
                            )
                            .background(Palette.tint, in: .circle)
                        }
                        .accessibilityLabel("\(count) asks waiting")
                        Spacer()
                        Image(systemName: "capsule.portrait").resizable().scaledToFit()
                            .frame(width: Metrics.Spacing.xl, height: Metrics.Spacing.xl)
                            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                            .background(Palette.tint, in: .circle)
                            .accessibilityLabel("Pendant recording (preview)")
                    }
                }
                ScrollView {
                    content.frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.bottom, Metrics.Spacing.m)
                }
                .defaultScrollAnchor(.top)
                if state != "notification" { dock }
            }
            .overlay { if glow { EdgeView(state: .rest, aura: .standard).allowsHitTesting(false) } }
        }

        @ViewBuilder private var content: some View {
            switch state {
            case "empty": Text("Hi, Alex").font(.greeting)
            case "empty-list": Text("Nothing waiting on you").font(.profileName)
            case "opening", "list", "multi", "long": list
            case "notice":
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                    Text("Bank connection unavailable").font(.profileName)
                    Text("Life cannot read new payments since Monday at 16:00.")
                    AskFoot(text: "There is nothing you need to do. Life will check again.")
                }
            case "arrival-held", "scrolled":
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    Text("What’s on Saturday?").font(.question)
                    Text("10:00 · Sketch workshop")
                    if state == "scrolled" {
                        Text("14:00 · Library")
                        Button("↓ New ask") { state = "open" }.buttonStyle(.pill(.quiet))
                    }
                }
            case "told":
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    Text("About \(fixture.card.title): \(lastWords)").font(.question)
                    Text("I’ll use that when I follow up on the form.")
                }
            case "notification":
                VStack(spacing: Metrics.Spacing.l) {
                    Text("10:02").font(.greeting)
                    AskFoot(text: "Tuesday, 1 December")
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        Button {
                            state = "open"
                        } label: {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                                Text("Life").font(.heading)
                                Text(fixture.card.title).font(.header)
                                Text(fixture.card.draft?.text ?? "").font(.body15)
                            }.frame(maxWidth: .infinity, alignment: .leading)
                        }.buttonStyle(.plain)
                        PillRow {
                            Button("Later") { state = "later" }.buttonStyle(.pill(.quiet))
                            Button("Send") { state = "away" }.buttonStyle(.pill(.filled))
                        }
                    }.padding(Metrics.Spacing.l).card()
                    AskFoot(text: "Tap notification to open the exact ask in Life.")
                }
            default:
                VStack(alignment: .leading, spacing: direction.gap) {
                    if scene.arrival == true { AskFoot(text: "While you were away, a reply came in.") }
                    GalleryCard(fixture: fixture, direction: direction, state: state) { next in
                        transition(next, key: activeKey)
                    }
                    if state == "away" { Text("Answered while you were away").font(.line).foregroundStyle(Palette.ok) }
                }
            }
        }

        private var list: some View {
            VStack(alignment: .leading, spacing: direction == .a ? Metrics.Spacing.xs : direction.gap) {
                if state == "opening" {
                    Text("Hi, Alex").font(.greeting)
                    AskFoot(text: "Your Mac needs one thing first.")
                } else {
                    Text("Waiting on you").font(.profileName)
                }
                ForEach(keys, id: \.self) { key in
                    let f = fixture(for: key)
                    let status = rows[key] ?? "open"
                    if direction == .b && key == "fix" { AskFoot(text: "Needs fixing") }
                    if direction == .b && key == "message" { AskFoot(text: "Your decisions") }
                    ThreadItemRow(
                        title: state == "long" && key == "task"
                            ? "Sign the workshop accessibility and reservation agreement" : f.card.title,
                        state: itemState(status), icon: f.icon, face: f.face,
                        line: receipts[status] ?? f.line, isOpen: opened.contains(key),
                        pill: status == "later"
                            ? RowPill(title: "Undo", id: nil) { transition("open", key: key) }
                            : f.outside == true && status == "open"
                                ? RowPill(title: "Later", id: nil) { transition("later", key: key) } : nil,
                        toggle: {
                            activeKey = key; if !opened.insert(key).inserted { opened.remove(key) }
                        }
                    ) {
                        GalleryDetail(fixture: f, direction: direction, state: status) { transition($0, key: key) }
                            .padding(.leading, direction == .b ? Metrics.disc : 0)
                    }
                }
                if state == "opening" {
                    Button("5 more") { state = "list" }.buttonStyle(.pill(.quiet))
                }
            }
        }

        private var dock: some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                if telling {
                    HStack {
                        AskFoot(text: "About \(fixture.card.title)")
                        Button {
                            transition("open", key: activeKey)
                        } label: {
                            Glyph(.close).frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        }.accessibilityLabel("Cancel Tell Life")
                    }
                }
                HStack(spacing: Metrics.Spacing.s) {
                    // The fixture field cannot record or call Life, unlike the production dictation field.
                    TextField(telling ? "About \(fixture.card.title)…" : "Ask Life…", text: $words)
                        .font(.body15).accessibilityLabel("Fictional preview words")
                    Glyph(.mic, size: 20).frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .accessibilityHidden(true)
                    Button {
                        lastWords = words; words = ""; transition("telling", key: activeKey)
                    } label: {
                        Glyph(.send, size: 20).frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                            .background(Palette.tint, in: .circle)
                    }.accessibilityLabel("Send preview words").disabled(words.isEmpty)
                }
            }
            .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.xs)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.sheet))
        }

        private func transition(_ next: String, key: String) {
            activeKey = key
            if listStates.contains(state) {
                rows[key] = next
                if foldedStates.contains(next) { opened.remove(key) } else { opened.insert(key) }
            } else {
                state = next
            }
            if let following = [
                "editing": "edited", "busy": "calendar-done", "held": "sending",
                "sending": fixtures[key]?.drafts.count == 2
                    ? "batch-sent" : fixtures[key]?.card.draft?.channel == "whatsapp" ? "sent" : "sent-final",
                "deleting": "deleted", "looking": key == "fix" ? "fix-progress" : "not-found", "telling": "told",
            ][next] {
                Task { @MainActor in
                    try? await Task.sleep(for: .seconds(1))
                    guard (listStates.contains(state) ? rows[key] : state) == next else { return }
                    transition(following, key: key)
                }
            }
        }
    }

    private func itemState(_ state: String) -> ItemState {
        switch state {
        case "later": .later
        case "waiting": .waitingOnSomeone
        case "outdated": .outdated
        case "queued": .queued
        case "stopped": .stopped
        case "underway": .underWay(progress: 0.55, estimate: receipts[state])
        default: successfulStates.contains(state) || foldedStates.contains(state) ? .settled : .needsYou
        }
    }

    private struct GalleryCard: View {
        let fixture: GalleryData.Fixture
        let direction: Direction
        let state: String
        let change: (String) -> Void
        @Environment(\.dynamicTypeSize) private var typeSize

        var body: some View {
            if foldedStates.contains(state) {
                ThreadItemRow(
                    title: fixture.card.title, state: itemState(state), icon: fixture.icon, face: fixture.face,
                    line: state == "settled" && fixture.card.title == "Close the studio visit"
                        ? "Closed · all steps done" : receipts[state],
                    pill: state == "later" ? RowPill(title: "Undo", id: nil) { change("open") } : nil,
                    canFold: false, toggle: {}
                ) { EmptyView() }
            } else if direction == .a {
                VStack(alignment: .leading, spacing: direction.gap) {
                    heading
                    detail
                }.padding(Metrics.Spacing.l).card()
            } else {
                VStack(alignment: .leading, spacing: direction.gap) {
                    heading
                    detail.padding(Metrics.Spacing.l).card()
                }
            }
        }

        @ViewBuilder private var heading: some View {
            if direction == .c {
                Text(fixture.card.title).font(.question)
                identity
            } else {
                let layout =
                    typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
                    : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
                layout {
                    if fixture.drafts.isEmpty { ItemDisc(face: fixture.face, icon: fixture.icon) }
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        Text(fixture.card.title).font(direction == .a ? .header : .profileName)
                        meta
                    }
                }
            }
        }

        @ViewBuilder private var identity: some View {
            if !fixture.line.isEmpty {
                HStack {
                    if fixture.drafts.isEmpty { ItemDisc(face: fixture.face, icon: fixture.icon) }
                    meta
                }
            }
        }

        private var meta: some View {
            let who = fixture.drafts.isEmpty ? fixture.who : nil
            let due = fixture.due
            let name = Text(who.map { $0 + (due == nil ? "" : " · ") } ?? "").foregroundStyle(Palette.muted)
            let deadline = Text(due ?? "").foregroundStyle(
                ["today", "tonight"].contains(due ?? "") ? Palette.flag : Palette.muted)
            return Text("\(name)\(deadline)").font(.line)
        }

        private var detail: some View {
            GalleryDetail(fixture: fixture, direction: direction, state: state, change: change)
        }
    }

    private struct GalleryDetail: View {
        let fixture: GalleryData.Fixture
        let direction: Direction
        let state: String
        let change: (String) -> Void
        @State private var note = ""
        @State private var selected = 0

        var body: some View {
            VStack(alignment: .leading, spacing: direction.gap) {
                if direction != .b { context }
                GalleryEvidence(
                    fixture: fixture, direction: direction, state: state, selected: $selected, change: change)
                if direction == .b { context }
                if let error = errors[state] { Text(error).font(.line).foregroundStyle(Palette.flag) }
                if state == "partial" {
                    Text("Mira Vale · Sent").font(.line).foregroundStyle(Palette.ok)
                    Text("Rowan Reed · Not sent").font(.line).foregroundStyle(Palette.flag)
                    AskFoot(text: "No automatic retry. Ask for a new draft if needed.")
                } else if state == "underway" {
                    HStack {
                        StillRing(progress: 0.55); AskFoot(text: "About 10 min left")
                    }
                } else if let receipt = receipts[state], state != "sent" {
                    Text(receipt).font(.line).foregroundStyle(
                        successfulStates.contains(state) ? Palette.ok : Palette.muted)
                }
                controls
            }
            .onAppear {
                if state == "note" { note = fixture.clip == nil ? "Spring exhibition" : "Rowan Reed" }
            }
        }

        private var context: some View { AskSentence(markdown: fixture.card.context ?? "") }

        @ViewBuilder private var controls: some View {
            switch state {
            case "held":
                AskFoot(text: "Held briefly. Nothing has left yet.")
                action("Cancel send", "cancelled", filled: true)
            case "sending": busy("Sending…"); AskFoot(text: "Waiting for confirmation")
            case "busy": busy("Adding…")
            case "looking": busy(fixture.mark == "doc" ? "Checking your Mac…" : "Checking bank…")
            case "delete":
                Text("Mira may have read it. She will see that a message was deleted.")
                PillRow {
                    action("Keep it", "sent"); action("Delete for both", "deleting", filled: true)
                }
            case "deleting": busy("Deleting…"); AskFoot(text: "Waiting for confirmation")
            case "sent":
                Text("Sent to Mira Vale").font(.line).foregroundStyle(Palette.ok)
                action("Delete for both", "delete")
            case "rating":
                Text("Sent").font(.line).foregroundStyle(Palette.ok)
                Text("How am I doing?")
                PillRow {
                    action("Helpful", "rated"); action("Not helpful", "rated"); action("Skip", "rated")
                }
            case "queued": action("Cancel queued send", "cancelled")
            case "stale", "queue-conflict": action("Prepare new draft", "editing")
            case "later": action("Undo", "open")
            case "stalled": action("Tell Life", "tell")
            case "editing": Button("Send") {}.buttonStyle(.pill(.filled)).disabled(true)
            case "open", "fix-progress", "qr-ready", "note", "edited", "tell", "telling", "failed", "action-failed",
                "cancelled", "not-found":
                if fixture.card.options.contains(where: { $0.takes == .note }) {
                    AskFoot(text: "Your words")
                    TextField("Type here", text: $note).font(.body15)
                        .padding(Metrics.Spacing.m).background(
                            Palette.tint, in: .rect(cornerRadius: Metrics.Radius.control))
                }
                if fixture.choices != nil || fixture.people?.count != 2 || fixture.card.title != "Which Rowan?" {
                    let options = fixture.card.options
                    let best =
                        fixture.choices == nil ? options.first { $0.id == fixture.card.recommended } : options[selected]
                    AnswerPills(
                        answers: options.map(\.label), recommended: best?.label,
                        sends: options.first { $0.outgoing == true }?.label,
                        hasLater: fixture.binary != true, isOneRow: fixture.binary == true,
                        disabled: Set(options.filter { $0.takes == .note && note.isEmpty }.map(\.label)),
                        say: { label in
                            guard let option = options.first(where: { $0.label == label }) else {
                                change("later"); return
                            }
                            change(
                                option.outgoing == true
                                    ? "held"
                                    : option.adds == true
                                        ? "busy"
                                        : option.runs == true
                                            ? "underway"
                                            : option.looks == true
                                                ? "looking"
                                                : ["drop", "no"].contains(option.id) ? "skipped" : "settled")
                        }
                    )
                    if fixture.binary == true {
                        PillRow {
                            action("Later", "later")
                            tellPill
                        }
                    } else {
                        tellPill
                    }
                } else {
                    tellPill
                }
            default: EmptyView()
            }
        }

        private var tellPill: some View {
            TellLifePill(
                tell: .init(phase: state == "telling" ? .telling : state == "tell" ? .armed : .idle) {
                    change("tell")
                })
        }

        private func action(_ label: String, _ next: String, filled: Bool = false) -> some View {
            Button(label) { change(next) }.buttonStyle(.pill(filled ? .filled : .quiet))
        }

        private func busy(_ label: String) -> some View {
            Button(label) {}.buttonStyle(.pill(.filled, isBusy: true)).disabled(true)
        }
    }

    private struct GalleryEvidence: View {
        let fixture: GalleryData.Fixture
        let direction: Direction
        let state: String
        @Binding var selected: Int
        @Environment(\.dynamicTypeSize) private var typeSize
        @State private var previewed: Set<String> = []
        @State private var editLabel = "Warmer"
        @State private var isRedrafted = false
        let change: (String) -> Void

        var body: some View {
            VStack(alignment: .leading, spacing: direction == .c ? Metrics.Spacing.xl : Metrics.Spacing.m) {
                if let clip = fixture.clip {
                    proof {
                        HStack(spacing: Metrics.Spacing.m) {
                            Image(systemName: "play.circle").font(.profileName).accessibilityLabel("Recording preview")
                            Text("“\(clip)”")
                        }
                    }
                }
                if let amount = fixture.needs.first(where: { $0.kind == "amount" }) {
                    proof { amountView(amount) }
                }
                ForEach(Array(fixture.needs.enumerated()), id: \.offset) { _, need in
                    if !["amount", "account"].contains(need.kind) { proof { needView(need) } }
                }
                if let guess = fixture.guess {
                    proof {
                        Text("Life’s guess").font(.line).foregroundStyle(Palette.ai)
                        Text(guess).font(.profileName)
                    }
                }
                if let people = fixture.people {
                    proof {
                        if fixture.card.title == "Which Rowan?" {
                            WhichPersonBlock(people: people) { _ in change("settled") }
                        } else {
                            ForEach(people, id: \.ref) { person in
                                HStack {
                                    Face(party: person, size: Metrics.disc)
                                    VStack(alignment: .leading) {
                                        Text(person.name)
                                        AskFoot(text: person.line ?? "")
                                    }
                                }
                            }
                        }
                    }
                }
                if let choices = fixture.choices {
                    ForEach(choices.indices, id: \.self) { i in
                        Button {
                            selected = i
                        } label: {
                            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                                Text(choices[i].text).font(.bodyStrong)
                                AskFoot(text: choices[i].sub)
                                if choices[i].best == true {
                                    Text("Life’s pick").font(.line).foregroundStyle(Palette.ai)
                                }
                                if selected == i { Text("Selected").font(.line).foregroundStyle(Palette.ok) }
                            }.frame(maxWidth: .infinity, alignment: .leading).padding(Metrics.Spacing.l).card()
                        }.buttonStyle(.plain).accessibilityAddTraits(selected == i ? .isSelected : [])
                    }
                }
                if !fixture.drafts.isEmpty { drafts }
                if let plan = fixture.card.plan {
                    proof {
                        AskFoot(text: "After your yes")
                        ForEach(Array(plan.enumerated()), id: \.offset) { _, step in
                            HStack {
                                Image(systemName: "circle").foregroundStyle(Palette.muted).accessibilityHidden(true)
                                VStack(alignment: .leading) {
                                    Text(step.text)
                                    AskFoot(text: (step.by == .owner ? "You · " : "") + (step.when ?? ""))
                                }
                            }
                        }
                        if let source = fixture.card.gathered?.text { previewButton(source) }
                    }
                }
                if let silence = fixture.card.onSilence { AskFoot(text: "If you leave it: \(silence)") }
            }
            .onAppear { isRedrafted = state == "edited" }
            .onChange(of: state) { _, new in if new == "edited" { isRedrafted = true } }
        }

        private func proof<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) { content() }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(direction == .b ? Metrics.Spacing.l : 0)
                .background(direction == .b ? Palette.tile : .clear, in: .rect(cornerRadius: Metrics.Radius.block))
        }

        private var drafts: some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                if state == "edited", let original = fixture.card.draft?.text {
                    VStack(alignment: .leading) {
                        AskFoot(text: "Earlier draft")
                        AskFoot(text: original)
                    }.padding(Metrics.Spacing.m).card()
                }
                ForEach(fixture.drafts.indices, id: \.self) { index in
                    let original = fixture.drafts[index]
                    let redraft = editLabel == "Shorter" ? fixture.shortened : fixture.edited
                    let check =
                        state == "deleted"
                        ? fixture.deleted ?? original
                        : isRedrafted || state == "edited" ? redraft ?? original : original
                    proof {
                        if let block = DraftBlock(
                            check: check,
                            delivery: sentStates.contains(state) || (state == "partial" && index == 0)
                                ? .sent : .notSent,
                            isBoxed: false
                        ) {
                            block
                        }
                    }
                }
                if let edits = fixture.card.edits, ["open", "editing", "edited", "failed", "cancelled"].contains(state)
                {
                    EditChips(edits: edits, busy: state == "editing" ? editLabel : nil) { label in
                        editLabel = label
                        change("editing")
                    }
                }
            }
        }

        private func amountView(_ need: GalleryData.Fixture.Need) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text("\(need.value ?? 0, format: .number) \(need.currency ?? "")").font(.idea)
                if let account = fixture.needs.first(where: { $0.kind == "account" }) {
                    facts([("To", account.holder ?? ""), ("Bank", account.bank ?? "")])
                    if !fixture.needs.contains(where: { $0.kind == "qr" }) {
                        copyRow(account.scheme == "iban" ? "IBAN" : "Account", account.number ?? "")
                    }
                }
            }
        }

        @ViewBuilder private func needView(_ need: GalleryData.Fixture.Need) -> some View {
            switch need.kind {
            case "access":
                ForEach(Array((need.steps ?? []).enumerated()), id: \.offset) { index, step in
                    HStack {
                        Image(systemName: state == "fix-progress" && index == 0 ? "checkmark.circle" : "circle")
                            .foregroundStyle(state == "fix-progress" && index == 0 ? Palette.ok : Palette.muted)
                            .accessibilityHidden(true)
                        Text(step.text)
                    }
                }
            case "text":
                if need.copy == true {
                    copyRow(need.label ?? "", need.text ?? "")
                } else if need.label == "What to say" {
                    AskFoot(text: "What to say"); PhraseBlock(text: need.text ?? "", mine: "")
                } else {
                    AskFoot(text: need.label ?? ""); Text(need.text ?? "")
                }
            case "app": previewButton("Open \(need.name ?? "app")")
            case "link":
                facts([("Website", URL(string: need.url ?? "")?.host() ?? "")])
                previewButton(need.vendor ?? "Open website")
            case "place": PlaceBlock(name: need.name ?? "", address: need.address ?? "")
            case "event":
                Text("Sat, 5 Dec, 10:00").font(.profileName)
                Text("11:30 end · \(need.place ?? "")")
                facts([("Reminders", "30 min, 1 day")])
            case "apify":
                Text(need.what ?? "")
                facts([
                    ("Estimated", "US$\((need.estimateUsd ?? 0).formatted(.number.precision(.fractionLength(2))))"),
                    ("Maximum", "US$\((need.maxUsd ?? 0).formatted(.number.precision(.fractionLength(2))))"),
                ])
            case "qr":
                if state == "qr-ready" {
                    QRImage(text: "Fictional non-payment design example").frame(width: Metrics.Tile.ring * 2)
                        .frame(maxWidth: .infinity).accessibilityLabel("Fictional QR, not payable")
                    AskFoot(text: "Code saved to Photos · demo, not payable")
                } else {
                    AskFoot(text: "Code from \(need.source ?? "")")
                    previewButton("Open message")
                }
            default: EmptyView()
            }
        }

        @ViewBuilder private func facts(_ pairs: [(String, String)]) -> some View {
            if typeSize.isAccessibilitySize {
                ForEach(pairs.indices, id: \.self) { i in fact(pairs[i]) }
            } else if direction == .b {
                LazyVGrid(
                    columns: [GridItem(.flexible()), GridItem(.flexible())], alignment: .leading,
                    spacing: Metrics.Spacing.s
                ) {
                    ForEach(pairs.indices, id: \.self) { i in fact(pairs[i]) }
                }
            } else {
                ForEach(pairs.indices, id: \.self) { i in
                    if direction == .a {
                        HStack(alignment: .firstTextBaseline) {
                            Text(pairs[i].0).font(.line).foregroundStyle(Palette.muted)
                            Spacer()
                            Text(pairs[i].1).font(.bodyStrong).multilineTextAlignment(.trailing)
                        }
                    } else {
                        fact(pairs[i])
                    }
                }
            }
        }

        private func fact(_ pair: (String, String)) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text(pair.0).font(.line).foregroundStyle(Palette.muted)
                Text(pair.1).font(.bodyStrong)
            }
        }

        private func copyRow(_ label: String, _ value: String) -> some View {
            HStack {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    AskFoot(text: label)
                    Text(value)
                }
                Spacer()
                Button {
                    previewed.insert(label)
                } label: {
                    Image(systemName: previewed.contains(label) ? "checkmark" : "doc.on.doc")
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .background(Palette.tint, in: .circle)
                }.accessibilityLabel(previewed.contains(label) ? "Copied in preview" : "Copy preview \(label)")
            }
        }

        private func previewButton(_ label: String) -> some View {
            Button(previewed.contains(label) ? "Preview only" : label) { previewed.insert(label) }
                .buttonStyle(.pill(.quiet)).accessibilityHint("Preview only; does not open an app")
        }
    }
#endif
