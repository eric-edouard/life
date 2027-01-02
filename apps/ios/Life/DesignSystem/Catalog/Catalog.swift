#if DEBUG
    import LifeThreadState
    import LifeWire
    import ContextMarkdown
    import LifeUI
    import SwiftUI
    import Wire

    /// The gallery and the named screenshot fixtures share these made-up samples.
    struct CatalogView: View {
        @State private var opened: Set<Int> = [0]
        // periphery:ignore - read through `$`, which Periphery misses on `@State`
        @State private var position: ScrollPosition
        var close: (() -> Void)?
        private let page: String?

        /// `scrolled` is where the page starts, for screenshots of a long page in screen-sized steps.
        init(page: String? = nil, scrolled: CGFloat = 0, close: (() -> Void)? = nil) {
            self.page = page
            self.close = close
            _position = State(initialValue: ScrollPosition(y: scrolled))
        }

        typealias Sample = CatalogSample
        typealias SectionSamples = (name: String, components: [Sample])

        private var groups: [SectionSamples] {
            [
                ("Foundations", valueSamples + buildingBlockSamples),
                ("Level 1 · Thread blocks", answerBlockSamples),
                ("Level 1 · Thread", threadSamples),
                ("Level 2 · Requests", askSamples),
                ("Level 2 · Request parts", askPartSamples),
                ("Level 3 · Matters", matterSamples),
                ("Messaging", messagingSamples),
                ("Settings", settingsSamples),
                ("Settings pictures", settingsPictureSamples),
                ("Controls", controlSamples),
                ("Setup", setupSamples),
            ]
        }

        var body: some View {
            if let page {
                let samples = groups.flatMap(\.components).filter { $0.route?.name == page || $0.id == page }
                    .sorted { ($0.route?.order ?? 0) < ($1.route?.order ?? 0) }
                ZStack {
                    Palette.bg.ignoresSafeArea()
                    ScrollView {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                            ForEach(samples) { $0.render() }
                        }
                        .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.xl)
                        .frame(maxWidth: Metrics.phoneWidth).frame(maxWidth: .infinity)
                    }
                    .scrollPosition($position)
                    // The status bar's band stays the page's own colour: no sample above the one captured shows in it.
                    .overlay(alignment: .top) {
                        Palette.bg.frame(height: Metrics.Spacing.zero).ignoresSafeArea(edges: .top)
                    }
                }
                .foregroundStyle(Palette.fg).font(.body15).preferredColorScheme(Self.scheme)
                .environment(\.isEveryAppInstalled, true)
            } else {
                CatalogGallery(groups: groups, close: close).environment(\.isEveryAppInstalled, true)
            }
        }

        /// `-catalogScheme light` or `dark` draws the catalog in that theme, for screenshots of both; none follows the
        /// system's.
        static let scheme: ColorScheme? =
            switch (CommandLine.arguments.drop { $0 != "-catalogScheme" }.dropFirst().first) {
            case "light": .light
            case "dark": .dark
            default: nil
            }

        private static let sample: CGFloat = 64

        private func section<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                Text(title).font(.heading).foregroundStyle(Palette.muted)
                content()
            }
        }

        static func fixture<T: Decodable>(_ json: String) -> T {
            do { return try JSONDecoder.wire.decode(T.self, from: Data(json.utf8)) } catch {
                preconditionFailure("Invalid catalog fixture: \(error)")
            }
        }

        static let organization: Party = fixture(
            #"{"ref":"organization:north-sails","kind":"organization","name":"North Sails","line":"Sail repairs"}"#
        )

        static let people: [Party] = fixture(
            #"[{"ref":"person:lena","kind":"person","name":"Lena Moreau","line":"From climbing"},{"ref":"person:sara","kind":"person","name":"Sara","line":"Next door"}]"#
        )

        var valueSamples: [Sample] {
            [
                Sample("Palette", route: ("values", 0)) {
                    section("Colour") {
                        swatches([
                            ("bg", Palette.bg), ("card", Palette.card), ("tile", Palette.tile),
                            ("paper", Palette.paper),
                            ("line", Palette.line), ("fg", Palette.fg), ("muted", Palette.muted),
                            ("faint", Palette.faint),
                            ("flag", Palette.flag), ("ai", Palette.ai), ("ok", Palette.ok), ("on", Palette.on),
                            ("tint", Palette.tint), ("glass", Palette.glass), ("wash", Palette.wash),
                        ])
                    }
                },
                Sample("Typography", route: ("values", 2)) {
                    section("Type") {
                        Text("Sara Lindqvist").font(.profileName)
                        Text("Reservation for four").font(.header)
                        Text("Lunch with Julien").font(.rowTitle)
                        Text("Sunday at 10:00, if that still works for you.").font(.body15)
                        Text("Two replies since Friday").font(.line).foregroundStyle(Palette.muted)
                        Text("Earlier").font(.heading).foregroundStyle(Palette.muted)
                        Text("14:18 · WhatsApp").font(.meta).foregroundStyle(Palette.faint)
                    }
                },
                Sample("Metrics", route: ("values", 3)) {
                    section("Radius: control 12, block 18, sheet 22, button a full pill") {
                        HStack(spacing: Metrics.Spacing.m) {
                            ForEach([Metrics.Radius.control, Metrics.Radius.block, Metrics.Radius.sheet], id: \.self) {
                                r in
                                RoundedRectangle(cornerRadius: r).fill(Palette.card).frame(height: Self.sample)
                            }
                            Capsule().fill(Palette.card).frame(height: Self.sample)
                        }
                    }
                },
            ]
        }

        var buildingBlockSamples: [Sample] {
            [
                Sample("PillStyle", route: ("blocks", 0)) {
                    section("Buttons: filled, quiet, done, busy, disabled") {
                        Button("Full width") {}.buttonStyle(.pill(.filled, size: .large))
                        Button("Row") {}.buttonStyle(.pill(.quiet, size: .row))
                        Button("Tile") {}.buttonStyle(.pill(.filled, size: .tile))
                        HStack {
                            Button("Yes") {}.buttonStyle(.pill(.filled, size: .compact))
                            Button("No") {}.buttonStyle(.pill(.quiet, size: .compact))
                            Button {
                            } label: {
                                Image(systemName: "checkmark").accessibilityLabel("Done")
                            }.buttonStyle(.pill(.done, size: .compact))
                        }
                        HStack {
                            Button("Sending") {}.buttonStyle(.pill(.filled, size: .compact, isBusy: true))
                            Button("Later") {}.buttonStyle(.pill(.quiet, size: .compact)).disabled(true)
                        }
                    }
                },
                Sample("ChoiceCheckbox") {
                    section("Multi-select checkbox and confirm pills (Level 1 + Level 2)") {
                        HStack(spacing: Metrics.Spacing.m) {
                            ChoiceCheckbox(isOn: false)
                            ChoiceCheckbox(isOn: true)
                        }
                        HStack(spacing: Metrics.Spacing.s) {
                            Button(ChoiceCheckbox.confirmLabel(count: 1)) {}
                                .buttonStyle(.pill(.filled, size: .compact, isCompactWidth: true))
                            Button(ChoiceCheckbox.confirmLabel(count: 2)) {}
                                .buttonStyle(.pill(.filled, size: .compact, isCompactWidth: true))
                            Button {
                            } label: {
                                HStack(spacing: Metrics.Spacing.xs) {
                                    Glyph(.tick, size: 15)
                                    Text("Done")
                                }
                            }.buttonStyle(.pill(.done, size: .compact, isCompactWidth: true))
                        }
                    }
                },
                Sample("QuietChip", route: ("blocks", 1)) {
                    section("Chips") {
                        HStack {
                            QuietChip("Warmer") {}; QuietChip("Shorter", isMuted: true) {};
                            QuietChip("In French", isBusy: true) {}
                        }
                    }
                },
                Sample("StillRing", route: ("blocks", 2)) {
                    HStack {
                        StillRing(progress: 0.25); StillRing(progress: 0.5); StillRing(progress: 1)
                    }
                },
                Sample("NetworkMark") {
                    FlowLayout(spacing: Metrics.Spacing.m) {
                        ForEach(
                            [
                                "whatsapp", "imessage", "messenger", "instagram", "linkedin", "telegram", "line",
                                "mail",
                                "contacts", "phone", "unknown",
                            ], id: \.self
                        ) {
                            NetworkMark(network: $0)
                        }
                    }
                },
                Sample("Glyph") {
                    let marks: [Glyph.Mark] = [
                        .search, .mic, .send, .close, .fold, .offline, .mac, .open, .tick, .bubble, .calendar, .pin,
                        .doc,
                        .person, .undo, .back, .stop, .clock, .card, .wave, .life, .bank, .pinned, .muted, .pause,
                        .alert, .trash,
                    ]
                    FlowLayout(spacing: Metrics.Spacing.m) {
                        ForEach(Array(marks.enumerated()), id: \.offset) { _, mark in Glyph(mark, size: 24) }
                    }
                },
                Sample("LifeIcon") {
                    FlowLayout(spacing: Metrics.Spacing.m) {
                        ForEach(LifeIcons.paths.keys.sorted(), id: \.self) { LifeIcon($0, size: 24) }
                    }
                },
                Sample("ShimmerText") { ShimmerText(text: Text("Looking at your calendar")) },
                Sample("Face") {
                    HStack(spacing: Metrics.Spacing.l) {
                        Face(party: Self.people[0], size: Metrics.profileFace)
                        Face(party: Self.organization, size: Metrics.profileFace)
                    }
                },
                Sample("FlowLayout") {
                    FlowLayout(spacing: Metrics.Spacing.s) {
                        ForEach(["Sunday", "Saturday", "Neither"], id: \.self) { Text($0) }
                    }
                },
                Sample("DictationField") {
                    DictationField.catalogStates
                    DictationField(prompt: "Ask Life", text: .constant("")).disabled(true)
                },
                Sample("AskComposer") {
                    AskComposerSample(keys: .send(isLit: true)).disabled(true)
                    AskComposerSample(keys: .stop).disabled(true)
                },
                Sample("NetworkIdentityRow") {
                    // A guessed person as WhatsApp shows them, then one known only by a group's anonymous id.
                    ForEach(
                        [
                            #"{"network":"WhatsApp","handle":"+33 6 12 34 56 78","shownName":"Idris B.","openUrl":"https://wa.me/33612345678"}"#,
                            #"{"network":"WhatsApp","handle":"123456789@lid"}"#,
                        ], id: \.self
                    ) { json in
                        if let identity = try? JSONDecoder.json().decode(
                            RequestForOwner.NetworkIdentity.self, from: Data(json.utf8))
                        {
                            NetworkIdentityRow(identity: identity)
                        }
                    }
                },
                Sample("LinkCard") {
                    // Each site with what it would say: a place, an appointment, a host Life doesn't know.
                    ForEach(
                        [
                            ("maps.apple.com", "Café Lune", "12 Rue Neuve, Lille"),
                            ("doctolib.fr", "Thu 9:30", "Dr Martin, physiotherapy"),
                            ("example.test", nil, "Opening hours and prices"),
                        ], id: \.0
                    ) { host, fact, line in
                        if let url = URL(string: "https://" + host) {
                            LinkCard(url: url, line: line, keyFact: fact).allowsHitTesting(false)
                        }
                    }
                    // A chat's link preview: only what the network sent.
                    if let url = URL(string: "https://example.test/route") {
                        LinkCard(
                            url: url, line: "A two-hour loop above the lake, open all year.",
                            title: "The ridge walk", image: Self.samplePhoto
                        ).allowsHitTesting(false)
                    }
                },
            ]
        }

        var threadSamples: [Sample] {
            [
                Sample("AnswerItalic", route: ("thread", 7)) {
                    // `*words*` and `_words_` read italic; a quote's `*source*` line, after a blank line or not, with its
                    // channel's mark, and the open mark when it links the message.
                    AnswerView(
                        parts: AnswerPart.parts(
                            of:
                                "Plain, *italic*, _also italic_ and ***bold italic***.\n\n> Moved to Friday.\n\n*Sam, mail, 3 Nov*\n\n> Fine by me.\n*Ana, chat, 4 Nov*\n\n> Confirm before Friday or it goes back.\n\n*[Relay Co, Mail, 7 Dec](life:msg:mail%7Cmail:x@example.com)*"
                        ), actions: BlockActions())
                },
                Sample("QuoteSourceRow", route: ("thread", 7)) {
                    // Under a quote: where it came from, opening the message when linked.
                    QuoteSourceRow(
                        source: QuoteSource([
                            Inline("Relay Co, Mail, 7 Dec", link: .life(ref: "msg:mail|mail:x@example.com", words: ""))
                        ]), step: .line)
                },
                Sample("ThreadTurnQuestion", route: ("thread", 0)) {
                    section("His question: short, with a reaction, long, waiting, not sent") {
                        VStack(spacing: Metrics.Spacing.s) {
                            ThreadTurnQuestion(words: "Book a physio near home", reaction: .handedOn)
                            ThreadTurnQuestion(words: "Lunch on Sunday at 10:00", reaction: .up)
                            ThreadTurnQuestion(
                                words:
                                    "Can you look at what Jade and Ben said about the flat this week and tell me who still waits on me?"
                            )
                            ThreadTurnQuestion(words: "Tell Lena I'm late", state: .waiting)
                            ThreadTurnQuestion(words: "Tell Lena I'm late", state: .failed)
                        }
                    }
                },
                Sample("EarlierDraftRow", route: ("thread", 1)) {
                    section("Earlier draft") { EarlierDraftRow(words: "Hi Lena, I'll be late, sorry!") }
                },
                Sample("ReactionMark", route: ("thread", 3)) {
                    section("Reactions: handed on, and the rating's three") {
                        HStack(spacing: Metrics.Spacing.l) {
                            ForEach(Reaction.allCases, id: \.self) { ReactionMark(reaction: $0).font(.header) }
                        }
                    }
                },
                Sample("RatingRow", route: ("thread", 4)) {
                    section("How am I doing? Marks: bad, okay, good (one \"rated\" line); a tap on one closes the row")
                    {
                        RatingRow()
                    }
                    ForEach(Reaction.rating, id: \.self) { RatingRow(picked: $0) }
                },
                Sample("SentLine", route: ("thread", 6)) {
                    section("Sent line: Undo, confirm, undoing, deleted") {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                            SentLine(to: "Lena", phase: .sent(canUndo: true, until: "Fri"))
                            SentLine(
                                to: "Lena",
                                phase: .confirming(
                                    "Lena will see “This message was deleted”, and may already have read it."))
                            SentLine(to: "Lena", phase: .undoing)
                            SentLine(to: "Lena", phase: .undone)
                            SentLine(to: "Lena", phase: .sent(canUndo: false))
                        }
                    }
                },
                Sample("NoticeBlock", route: ("thread", 8)) {
                    section("Notice, and back") {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                            NoticeBlock(title: "Your computer isn’t answering · since 10:42", mark: .mac)
                            NoticeBlock(title: "You’re offline · since 15:40", mark: .offline)
                            Text("Back · 2 sent").font(.line).foregroundStyle(Palette.muted)
                        }
                    }
                    NoticeBlock(title: "Back online", isSettled: true, mark: .tick)
                    section("In Messaging, where nothing waits to go") {
                        ForEach([true, false], id: \.self) { isOffline in
                            let notice = OutOfReachNotice.of(isOffline ? .offline : .computerNotAnswering)
                            NoticeBlock(
                                title: notice.title, message: "Since 10:42. \(notice.messagingWords)",
                                mark: notice.mark)
                        }
                    }
                },
                Sample("StepsLine", route: ("thread", 5)) {
                    ThreadTurnQuestion(words: "Did I promise the deck by Friday or just say I’d try?")
                    AnswerView(parts: [.markdown("On Tuesday, you said you’d try.")], actions: BlockActions())
                    StepsLine(verb: "Reading", what: "earlier messages")
                    section("Before the first words") {
                        StepsLine(stage: .sending)
                        StepsLine(stage: .received)
                        StepsLine(stage: .queued)
                        StepsLine(isCompacting: true)
                        StepsLine()
                    }
                    section("After Hey Life: still listening, his voice again, closed") {
                        HearingLine(line: StepsLine(), isOn: true, level: nil)
                        HearingLine(line: StepsLine(), isOn: true, level: 0.8)
                        HearingLine(line: StepsLine(), isOn: false, level: nil)
                    }
                    section("Interrupted") {
                        StepsLine(stage: .reconnecting)
                        StepsLine(stage: .offline)
                    }
                },
                Sample("ThreadItemRow", route: ("items", 0)) { items },
                Sample("ItemDisc") {
                    HStack {
                        ItemDisc(face: nil)
                        ItemDisc(face: .party(Self.people[0]))
                        ItemDisc(face: .initial("L"))
                        ItemDisc(face: .network("mail"))
                        ItemDisc(face: .icon("home"))
                        ItemDisc(face: .mark(.pin))
                    }
                },
                Sample("MarkdownView", route: ("thread", 2)) {
                    MarkdownView(text: "Sunday at **10:00**.\n\n- Bring a coat\n- Meet outside")
                },
            ]
        }

        private var trainQuestion: LifeBlock.Question {
            .init(
                name: "Train", question: "Which train on Friday?",
                answers: [
                    .init(answer: "16:40", why: "Arrives 19:55."),
                    .init(answer: "18:40", why: "Arrives 21:55, 24 € less."),
                ], recommended: "16:40")
        }

        private var choresQuestion: LifeBlock.Question {
            .init(
                name: "Help", question: "What should I take care of?",
                answers: [
                    .init(answer: "Guest list"), .init(answer: "Cake", why: "Two bakeries can still do Friday."),
                ],
                isSeveral: true)
        }

        var answerBlockSamples: [Sample] {
            [
                Sample("AskList", model: .items) { items },
                Sample("QuestionBlock", route: ("asks", 2), model: .question) {
                    QuestionBlock(answers: ["Sunday", "Saturday"])
                    QuestionBlock(answers: ["Sunday", "Saturday", "Neither"], recommended: "Sunday")
                    QuestionBlock(answers: ["Thanks", "Does the background setting work now?"])
                },
                Sample("QuestionsBlock", route: ("asks", 2), model: .question) {
                    QuestionsBlock(turn: QuestionTurn(asked: [AskedQuestion(id: 0, question: trainQuestion)]))
                    QuestionsBlock(
                        turn: QuestionTurn(asked: [
                            AskedQuestion(id: 0, question: trainQuestion, state: .answered("16:40"), isAlone: false),
                            AskedQuestion(id: 1, question: choresQuestion, isAlone: false),
                        ]))
                    QuestionsBlock(
                        turn: QuestionTurn(asked: [
                            AskedQuestion(
                                id: 0, question: trainQuestion, state: .settled(how: "You bought the ticket"))
                        ]))
                },
                Sample("ContactBlock", model: .contact) {
                    ContactAnswer(contacts: [
                        LifeBlock.Contact(
                            name: "Café Lune",
                            number: "+33 1 42 68 50 00",
                            kind: .organization
                        ),
                        LifeBlock.Contact(
                            name: "Claire Moreau",
                            number: "+33 6 12 34 56 78",
                            kind: .person
                        ),
                    ])
                },
                Sample("FilesBlock", model: .files) {
                    SentFiles(files: [
                        ThreadFile(
                            id: "file_" + String(repeating: "0a", count: 32), name: "Rent 2026.xlsx",
                            type: "application/octet-stream", size: 8421)
                    ])
                    .allowsHitTesting(false)
                },
                Sample("LinksBlock", model: .links) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        if let pr = URL(string: "https://github.com/example/repo/pull/42") {
                            LinkCard(url: pr, line: "Review summary and deployment notes", title: "Release check")
                                .allowsHitTesting(false)
                        }
                        if let report = URL(string: "https://example.test/report") {
                            LinkCard(url: report, line: "Published report and summary", title: "Weekly audit")
                                .allowsHitTesting(false)
                        }
                    }
                },
                Sample("PlaceBlock", route: ("asks", 8), model: .place) {
                    // Through an answer's maps chips: every maps app, as the gallery counts them, then this phone's.
                    let place = LifeBlock.Place(address: "12 Rue Neuve, Lille", name: "Café Lune")
                    PlaceAnswer(place: place)
                    PlaceAnswer(place: place).environment(\.isEveryAppInstalled, false)
                },
                Sample("RichVisualView", model: .visual) {
                    RichVisualView(
                        visual: LifeBlock.Visual(
                            html: """
                                <div class="card stack">
                                  <div class="row"><h3>This week</h3><span class="pill num">330 THB</span></div>
                                  <div class="row"><span>Coffee</span><span class="num muted">90 THB</span></div>
                                  <div class="row"><span>Lunch</span><span class="num muted">240 THB</span></div>
                                </div>
                                """,
                            fallback: "Coffee 90 THB, Lunch 240 THB (Total 330 THB).",
                            title: "This week"
                        )
                    )
                },
                Sample("SettingRow", model: .settings) { settingRows },
                Sample("SettingName") {
                    SettingName(title: "Deadline margin", info: Self.settingsSample.first?.info)
                },
                Sample("ChoicePills") {
                    ChoicePills(
                        choices: ["Only what I ask", "Urgent only", "Life decides"],
                        selection: .constant("Life decides"))
                },
                Sample("SettingStepper") {
                    SettingStepper(value: .constant(450), range: 200...800, step: 50)
                },
                Sample("DefaultLine") {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                        DefaultLine(word: "3 days")
                        DefaultLine(word: "3 days", differs: true)
                    }
                },
                Sample("SettingInfoSheet") {
                    if let info = Self.settingsSample.first?.info { SettingInfoSheet(info: info) }
                },
                Sample("PicturesBlock", model: .pictures) { PicturesBlock.catalogSample },
            ]
        }

        var askSamples: [Sample] {
            [
                Sample("DraftView", route: ("asks", 1)) {
                    Self.draftsByDelivery
                    Self.draftsByPlace
                },
                Sample("DraftAnswerBar", route: ("asks", 1)) {
                    ForEach(Array(Self.barStates.enumerated()), id: \.offset) { _, state in
                        Self.answerBars(state)
                    }
                    ForEach([DraftView.Context.card, .matter], id: \.self) { context in
                        Self.answerBar(
                            .open(failure: nil), context: context,
                            blockedBy: .init(by: "Lena", text: "Actually, can we say 11?", canSend: true))
                    }
                },
                Sample("EditChips", route: ("asks", 4)) {
                    section(#"A draft's quick edits: a tap ("edit:tap"), or his words ("edit:words")"#) {
                        EditChips(edits: ["Warmer", "Shorter", "In French"])
                    }
                    EditChips(edits: ["Warmer", "Shorter"], busy: "Shorter")
                },
                Sample("AnswerPills") {
                    AnswerPills(
                        answers: [
                            .init(id: "done", label: "Done"),
                            .init(
                                id: "not-yet", label: "Not yet", effect: "Stays open. Life asks again tomorrow 9:00",
                                effectHighlight: "Overdue since 12 Dec."),
                        ],
                        summaryEffect: "Done closes the repair and its 2 to-dos.",
                        recommended: "done", hasLater: false)
                    AnswerPills(
                        answers: [
                            .init(id: "send", label: "Send to Jonas", disabledReason: "Sending needs your computer."),
                            .init(id: "discard", label: "Discard"),
                        ],
                        recommended: "send", sends: "send", laterEffect: "Back tomorrow 9:00", disabled: ["send"])
                    AnswerPills(
                        answers: ["Yes", "No"].map { AnswerPills.Answer($0) }, recommended: "Yes", hasLater: false,
                        isOneRow: true, disabled: ["No"])
                    QueuedAnswerView(chosenLabel: "Done") {}
                    QueuedAnswerView(chosenLabel: "Done", isSending: true) {}
                },
            ]
        }

        var settingsSamples: [Sample] {
            [
                Sample("SettingsNote") { SettingsNote(text: "Changes apply to new messages only.") },
                Sample("SettingsBlock", route: ("settings", 0)) { settings },
                Sample("SettingSwitchRow") { switchRows },
            ]
        }

        var askPartSamples: [Sample] {
            [
                Sample("AskSentence") {
                    AskSentence(markdown: "Move lunch to **Sunday**?")
                    AskSentence(markdown: "She asked on Friday.", isMuted: true)
                },
                Sample("AskFoot") { AskFoot(text: "Yes: I move the booking to Sunday.") },
                Sample("SaidMessage") { SaidMessage(text: "Les papiers du chat sont prêts.", line: "LINE, Thu 8 Oct") },
                Sample("MessageTranslation") {
                    TranslationInset(ink: Palette.fg) { Text("Hello, how is it going today?") }
                },
                Sample("PersonCards") { PersonCards(people: Self.people) },
                Sample("PersonChips") { PersonChips(people: Self.people + [.owner]) },
                Sample("PersonPickList") {
                    PersonPickList(
                        suggested: Array(Self.people.prefix(1)), others: Array(Self.people.dropFirst()),
                        newName: "Clara", pick: { _ in }, create: { _ in })
                },
                Sample("NeedRows") {
                    NeedRows(rows: [
                        .init(glyph: .amount, text: "180 €", isFigure: true),
                        .init(glyph: .note, text: "Invoice 214", action: .copy("214", label: "Copy")),
                    ])
                },
                Sample("RequestCard") {
                    let requestForOwner: RequestForOwner = Self.fixture(
                        String(Self.cardJSON("whatsapp").dropLast())
                            + #","needs":[{"kind":"amount","line":"180 €","value":180,"currency":"EUR"}]}"#
                    )
                    RequestCard(requestForOwner: requestForOwner)
                },
                Sample("AmountBox") { AmountBox(text: "180 €", copy: "180") },
                Sample("CopyButton") { CopyButton(text: "180", label: "Copy the amount") },
                Sample("QRImage") {
                    QRImage(text: "catalog sample").frame(width: Metrics.payCode, height: Metrics.payCode)
                },
                Sample("PayCodeBox") {
                    let requestForOwner: RequestForOwner = Self.fixture(
                        String(Self.cardJSON("whatsapp").dropLast())
                            + #","needs":[{"kind":"qr","line":"Payment code","source":"Invoice 214","payload":"catalog sample"}]}"#
                    )
                    if let code = requestForOwner.payCode { PayCodeBox(code: code) }
                },
                Sample("EventBox") {
                    EventBox(rows: [
                        .init(glyph: .note, text: "Lunch on Sunday"), .init(glyph: .note, text: "10:00 · Café Lune"),
                        .init(glyph: .note, text: "Reminders: 1 h before, 10 min before"),
                    ])
                },
                Sample("CallBox") {
                    let needs: [RequestForOwner.Need] = Self.fixture(
                        #"[{"kind":"call","line":"Call Kit Rowan, +33 1 99 00 12 34","name":"Kit Rowan","number":"+33199001234","role":"Notary","source":"Kit’s mail of 20 Nov"},{"kind":"call","line":"Call Alexandra Featherstonehaugh-Rowan, +33 1 99 00 12 35","name":"Alexandra Featherstonehaugh-Rowan","number":"+33199001235","source":"The letter she sent on 18 Nov"}]"#
                    )
                    ForEach(needs.compactMap(\.call), id: \.url) { CallBox(call: $0) }
                    if let call = needs.first?.call { CallBox(call: call, canCall: false) }
                },
                Sample("PlanSentence") {
                    PlanSentence(
                        steps: Self.fixture(
                            #"[{"by":"agent","text":"Find a table"},{"by":"owner","text":"Confirm the booking","when":"today"}]"#
                        ))
                },
                Sample("ReadAlong") {
                    ReadAlong(
                        source: .init(
                            Self.fixture(#"{"text":"Sunday at ten, if that still works."}"#) as RequestForOwner.Clip)
                    )
                    ReadAlong(
                        source: .init(
                            Self.fixture(
                                #"{"text":"Say hi to Kit","words":[[0,300,3],[400,600,3],[700,800,3],[900,1200,4]],"audio":{"jobId":"00000000-0000-4000-8000-000000000001","start":0,"end":1.2}}"#
                            ) as RequestForOwner.Clip)
                    ).allowsHitTesting(false).disabled(true)
                },
            ]
        }

        private func swatches(_ list: [(String, Color)]) -> some View {
            LazyVGrid(
                columns: [GridItem(.adaptive(minimum: 72), spacing: Metrics.Spacing.s)], spacing: Metrics.Spacing.m
            ) {
                ForEach(list, id: \.0) { name, color in
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        RoundedRectangle(cornerRadius: Metrics.Radius.control).fill(name == "on" ? Palette.fg : color)
                            .frame(height: Metrics.disc)
                            .overlay { if name == "on" { Circle().fill(color).padding(Metrics.Spacing.s) } }
                        Text(name).font(.meta).foregroundStyle(Palette.muted)
                    }
                }
            }
        }

        private var items: some View {
            let states: [(String, Glyph.Mark, ItemState, String?)] = [
                ("Reply to Sara about Sunday", .bubble, .needsYou, "Sara · today"),
                ("Renew the passport", .doc, .later, "Later · tomorrow 9:00"),
                (
                    "Find a physio near home", .search, .underWay(progress: 0.4, estimate: "About 10 min left"),
                    nil
                ),
                ("Waiting for the landlord", .pin, .waitingOnSomeone, "Waiting on the landlord · Thu"),
                ("Book the dentist", .calendar, .settled, "Done"),
                ("Tell Lena I'm late", .bubble, .undone("Unsent for everyone"), nil),
                ("Check the receipt", .search, .looking, nil),
                ("Old plan for Friday", .calendar, .outdated, "Sara wrote since"),
                ("Send the invoice", .bubble, .queued, UICopy.queued),
                ("Look for a flat", .search, .stopped, nil),
            ]
            return section("Thread item: every state; the first one unfolded") {
                VStack(spacing: Metrics.Spacing.xs) {
                    ForEach(Array(states.enumerated()), id: \.offset) { i, item in
                        ThreadItemRow(
                            title: item.0, state: item.2, icon: item.1, line: item.3, isOpen: opened.contains(i),
                            toggle: { if !opened.insert(i).inserted { opened.remove(i) } }
                        ) {
                            AnswerPills(answers: ["Yes", "No"].map { AnswerPills.Answer($0) }, recommended: "Yes")
                        }
                    }
                }
            }
        }

        /// A made-up card carrying a draft to Lena (or Helene, for mail), as the connector sends it.
        /// Each network's draft through its sends, then three bubbles waiting and stopped after the first.
        @ViewBuilder private static var draftsByDelivery: some View {
            ForEach(["whatsapp", "imessage", "mail"], id: \.self) { channel in
                let ownerRequest = draft(channel, isMail: channel == "mail")
                ForEach(Array(deliveries.enumerated()), id: \.offset) { _, phase in
                    DraftView(requestForOwner: ownerRequest, context: .card, delivery: phase)
                }
            }
            let bubbles = draft("whatsapp", hasBubbles: true)
            DraftView(requestForOwner: bubbles, context: .card, edit: { _ in sampleTap() })
            DraftView(requestForOwner: bubbles, context: .card, delivery: .partlySent(sent: 1, of: 3))
        }

        private static let deliveries: [DraftDelivery] = [
            .notSent, .handed(bubbles: 1), .sent, .mayHaveGone(confirmed: 0),
        ]

        /// The same draft in each place, redrafting, with a photo, a mention, to copy, and words alone.
        @ViewBuilder private static var draftsByPlace: some View {
            let bubbles = draft("whatsapp", hasBubbles: true)
            ForEach([DraftView.Context.chat, .matter, .notification], id: \.self) { context in
                DraftView(requestForOwner: bubbles, context: context, edit: { _ in sampleTap() })
            }
            DraftView(requestForOwner: bubbles, context: .card, isRedrafting: true)
            // A draft with a photo: its thumbnail, at its final size while it loads.
            DraftView(requestForOwner: photoDraft(), context: .card, edit: { _ in sampleTap() })
            DraftView(requestForOwner: mentionedDraft(), context: .card, delivery: .sent)
            // Drafts to copy: Life can't send into the chat, so each bubble (a mail's words) has its copy mark.
            DraftView(requestForOwner: draft("whatsapp", hasBubbles: true, isToCopy: true), context: .card)
            DraftView(requestForOwner: draft("mail", isMail: true, isToCopy: true), context: .card)
            // Nothing obvious to write: what it could be about, then with no idea at all.
            ForEach([Self.sampleSuggestions, []], id: \.count) { suggestions in
                DraftView(
                    card: "", draft: .init(to: "Lena", channel: "whatsapp", words: []),
                    recipient: .init(name: "Lena", network: "WhatsApp"), context: .chat, suggestions: suggestions,
                    pickSuggestion: { _ in sampleTap() })
            }
            // Words alone: a draft-ready push read without its card.
            DraftView(words: ["Yes, I'll be there", "By 10:15"], to: "", channel: nil)
        }

        private static let sampleSuggestions: [LifeBlock.Question.Answer] = [
            .init(answer: "Settle the train back", why: "You both leave around Sunday, no train booked"),
            .init(answer: "Send the climbing photos", why: "She asked on Tuesday"),
            .init(answer: "Wish her luck for Friday", why: "Her exam is at 9"),
        ]

        private static let barStates: [DraftBarState] = [
            .writing, .suggesting, .open(failure: nil), .open(failure: "WhatsApp is down"), .redrafting,
            .busy(option: "no-reply"),
            .sending, .notSent("WhatsApp is down"), .mayHaveGone, .later(until: Date(timeIntervalSinceNow: 3600 * 20)),
            .scheduled(at: Date(timeIntervalSinceNow: 3600 * 20)),
        ]

        /// One bar state on the chat page, the card and the matter page.
        private static func answerBars(_ state: DraftBarState) -> some View {
            ForEach([DraftView.Context.chat, .card, .matter], id: \.self) { context in
                answerBar(state, context: context)
            }
        }

        private static func answerBar(
            _ state: DraftBarState, context: DraftView.Context, blockedBy: DraftAnswerBar.BlockedBy? = nil
        ) -> DraftAnswerBar {
            let tap: () -> Void = { sampleTap() }
            return DraftAnswerBar(
                ref: "dec_catalog", context: context,
                answers: DraftAnswers(options: draftOptions, askAgainAt: Date(timeIntervalSinceNow: 3600 * 20)),
                destination: DraftDestination(name: "Lena", network: "WhatsApp"), look: .of("whatsapp"), state: state,
                namesRecipient: context == .matter, whyNotSend: nil, blockedBy: blockedBy, now: Date(),
                pick: { _ in tap() }, later: tap,
                edit: tap, change: tap, stop: tap, check: tap)
        }

        /// A sample's tap: the catalog answers nothing.
        static func sampleTap() { _ = () }

        /// A draft's answers as Life marks them: Send, Discard (`discards`), No reply needed (`closes`).
        static let draftOptions: [RequestForOwner.Option] = {
            let json =
                #"[{"id":"send","label":"Send","outgoing":true},{"id":"discard","label":"Discard","role":"discard","discards":true},"#
                + #"{"id":"no-reply","label":"No reply needed","role":"no-reply","closes":{"action":"drop","matterOutcome":"no_matter","remainingSteps":0,"steps":[],"todoItems":[]}}]"#
            return fixture(json)
        }()

        /// A draft with a photo of its own (`GET /files/<card>/<n>`), drawn as its thumbnail.
        private static func photoDraft() -> RequestForOwner {
            let json: String =
                #"{"ref":"dec_catalog_photo","cardVersion":"0000000000000000","group":"agent question","title":"Reply","question":"Send this?","#
                + #""asker":"agent_service","options":[],"clips":[],"likelyPeople":[],"links":[],"#
                + #""draft":{"to":"Lena","channel":"whatsapp","text":"Here's the view from the terrace","#
                + #""files":[{"mime":"image/jpeg","name":"Photo","size":284000}]}}"#
            return fixture(json)
        }

        private static func mentionedDraft() -> RequestForOwner {
            let who: String = #""sender":{"kind":"person","name":"Lena Moreau","ref":"person:inf_lena"}"#
            let recent: String = #"[{"at":"2026-11-25T09:00:00.000Z",\#(who),"text":"Are you still coming Sunday?"}]"#
            let json: String =
                #"{"ref":"dec_catalog_mention","cardVersion":"0000000000000000","group":"agent question","title":"Reply","question":"Send this?","#
                + #""asker":"agent_service","options":[],"clips":[],"likelyPeople":[],"links":[],"#
                + #""draft":{"to":"Sunday plans","channel":"whatsapp","text":"Hi @Lena, I'll be there by 10:15!","#
                + #""mentions":[{"name":"Lena"}],"recent":\#(recent)}}"#
            return fixture(json)
        }

        private static func draft(
            _ channel: String, isMail: Bool = false, hasBubbles: Bool = false, isToCopy: Bool = false
        ) -> RequestForOwner {
            fixture(cardJSON(channel, isMail: isMail, hasBubbles: hasBubbles, isToCopy: isToCopy))
        }

        /// That card's JSON, also a component link's default card (`ComponentLinkView`).
        static func cardJSON(
            _ channel: String, isMail: Bool = false, hasBubbles: Bool = false, isToCopy: Bool = false,
            group: String = "agent question"
        ) -> String {
            let who = #""sender":{"kind":"person","name":"Lena Moreau","ref":"person:inf_lena"}"#
            let recent =
                #"[{"at":"2026-11-25T09:00:00.000Z",\#(who),"text":"Are you still coming Sunday?"}]"#
            let bubbles =
                #""bubbles":["Oui, j'y serai","Vers 10h15","Désolé !"],"translations":["Yes, I'll be there","By 10:15","Sorry!"]"#
            let blocked = isToCopy ? #""sendBlocked":"its bridge isn’t on this computer","# : ""
            let draft =
                hasBubbles
                ? #"{\#(blocked)"to":"Lena","channel":"\#(channel)",\#(bubbles),"recent":\#(recent)}"#
                : isMail
                    ? #"{\#(blocked)"to":"Helene","channel":"mail","from":"me@example.test","subject":"Re: Lease","text":"Signed, attached."}"#
                    : #"{\#(blocked)"to":"Lena","channel":"\#(channel)","text":"Yes, I'll be there by 10:15. Sorry!","recent":\#(recent)}"#
            return
                #"{"ref":"dec_catalog","cardVersion":"0000000000000000","group":"\#(group)","title":"Reply","question":"Send this?","asker":"agent_service","#
                + #""options":[],"clips":[],"likelyPeople":[],"links":[],"draft":\#(draft)}"#
        }

        private var settings: some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                section("Settings block: switches, a tick after a change") {
                    SettingsBlock { switchRows }
                }
            }
        }

        /// One `SettingRow` per kind, on made-up settings shaped as `read_settings` sends them.
        /// Made-up settings as `read_settings` gives them.
        private static var settingsSample: [Setting] {
            let json = #"""
                {"sections":[{"id":"general","title":"General"}],"settings":[
                {"key":"a","label":"Interrupt level","section":"general","control":{"kind":"pills"},"default":"medium",
                 "value":"high","isChanged":true,"rules":[],"choices":[{"label":"Only what I ask","value":"asked"},
                 {"label":"Urgent only","value":"high"},{"label":"Life decides","value":"medium"}],
                 "info":{"title":"Interrupt level","what":"What may push.","effect":"Fewer pushes.","default":"Life decides."}},
                {"key":"b","label":"Deadline margin","caption":"Hours before a deadline","section":"general",
                 "control":{"kind":"stepper","min":0,"max":48},"default":3,"value":3,"isChanged":false,"rules":[]},
                {"key":"c","label":"Update checks","section":"general","control":{"kind":"switch"},"default":true,
                 "value":true,"isChanged":false,"rules":[]},
                {"key":"d","label":"Mail to","section":"general","control":{"kind":"text"},"value":"sam@example.com",
                 "isChanged":true,"rules":["leaves"]}]}
                """#
            return (try? SettingsView.parsed(json))?.settings ?? []
        }

        private var settingRows: some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                ForEach(Self.settingsSample) { SettingRow(setting: $0, value: $0.value) { _ in } }
            }
        }

        @ViewBuilder private var switchRows: some View {
            SettingSwitchRow(title: "Transcription", isOn: true)
            SettingSwitchRow(title: "Newsletters", isOn: false, isTicked: true)
        }
    }

    private struct AskComposerSample: View {
        let keys: Composer.Keys
        @FocusState private var isFocused: Bool

        var body: some View {
            AskComposer<EmptyView>(
                prompt: "Ask Life", text: .constant("Sunday at 10:00"), focused: $isFocused, keys: keys,
                send: { _, _ in },
                stop: {}, plus: nil)
        }
    }

    #Preview("Catalog") { CatalogView(page: "blocks") }
#endif
