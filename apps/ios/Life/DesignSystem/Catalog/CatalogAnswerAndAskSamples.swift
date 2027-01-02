#if DEBUG
    import LifeThreadState
    import LifeUI
    import LifeWire
    import SwiftUI
    import Wire

    extension CatalogView {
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
    }
#endif
