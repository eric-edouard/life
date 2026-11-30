import LifeConnector
import Library
import SwiftUI

#if DEBUG
    /// The gallery and the named screenshot fixtures share these made-up samples.
    struct CatalogView: View {
        @State private var state = CatalogView.launchState
        @State private var aura = AuraSetting.standard
        @State private var opened: Set<Int> = [0]
        @State private var position: ScrollPosition
        private var component: String?
        private let page: String

        /// `scrolled` is where the page starts, for screenshots of a long page in screen-sized steps.
        init(page: String = "", scrolled: CGFloat = 0) {
            self.page = page
            _position = State(initialValue: ScrollPosition(y: scrolled))
        }

        init(component: String) {
            self.init()
            self.component = component
        }

        static let groups: [(name: String, components: [String])] =
            [
                (
                    "Answer blocks",
                    [
                        "ItemsBlock", "QuestionBlock", "DocumentBlock", "TableBlock", "PhraseBlock", "PlaceBlock",
                        "WhichPersonBlock", "LiveSettingsBlock", "PicturesBlock",
                    ]
                ),
                ("Values", ["Palette", "AuraSetting", "Typography", "Metrics"]),
                (
                    "Building blocks",
                    [
                        "PillStyle", "QuietChip", "StillRing", "NetworkMark", "Glyph", "ShimmerText", "FlowLayout",
                        "CredentialField", "DictationField", "LinkCard",
                    ]
                ),
                (
                    "Thread",
                    [
                        "ThreadTurnQuestion", "EarlierDraftRow", "ReactionMark", "RatingRow", "SentLine",
                        "HeldSeparator", "NoticeBlock", "StepsLine", "ThreadItemRow", "ThinkingMark", "ItemDisc",
                        "MarkdownView",
                    ]
                ),
                ("Asks", ["AskCard", "DraftBlock", "OfferBlock", "EditChips", "AnswerPills", "TellLifePill"]),
                ("Settings", ["SettingsBlock", "SettingSwitchRow", "SettingValueRow", "PillRow"]),
                ("Aura", ["AuraKnobs", "EdgeView"]),
                (
                    "Ask parts",
                    [
                        "AskSentence", "AskFoot", "PersonCards", "PersonChips", "NeedRows", "AmountBox", "SpendLine",
                        "QRImage", "PayCodeBox", "EventBox", "PlanSentence", "ReadAlong",
                    ]
                ),
            ] + additionalGroups

        private static let launchPages = [
            "values": ["Palette", "AuraSetting", "Typography", "Metrics"],
            "blocks": ["PillStyle", "QuietChip", "StillRing"],
            "thread": [
                "ThreadTurnQuestion", "EarlierDraftRow", "MarkdownView", "ReactionMark", "RatingRow", "StepsLine",
                "SentLine", "HeldSeparator", "NoticeBlock",
            ],
            "items": ["ThreadItemRow"],
            "asks": [
                "AskCard", "DraftBlock", "QuestionBlock", "OfferBlock", "EditChips", "DocumentBlock", "TableBlock",
                "PhraseBlock", "PlaceBlock",
            ],
            "settings": ["SettingsBlock"], "aura": ["AuraKnobs"],
        ]

        var body: some View {
            if let component {
                VStack(alignment: .leading, spacing: Metrics.Spacing.m) { sample(component) }
            } else {
                ZStack {
                    Palette.bg.ignoresSafeArea()
                    ScrollView {
                        VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                            ForEach(Self.launchPages[page] ?? [], id: \.self) { name in sample(name) }
                        }
                        .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.xl)
                        .frame(maxWidth: Metrics.phoneWidth).frame(maxWidth: .infinity)
                    }
                    .scrollPosition($position)
                    if page == "aura" { EdgeView(state: state, aura: aura) }
                }
                .foregroundStyle(Palette.fg).font(.body15).preferredColorScheme(.dark)
            }
        }

        /// `-auraState still` starts the aura page on that state, for screenshots.
        private static var launchState: EdgeState {
            let named = CommandLine.arguments.drop { $0 != "-auraState" }.dropFirst().first
            let names = AuraKnobs.stateNames
            return names.first { $0.value.lowercased().replacingOccurrences(of: " ", with: "") == named }?.key ?? .rest
        }

        private static let sample: CGFloat = 64

        private func section<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                Text(title).font(.heading).foregroundStyle(Palette.muted)
                content()
            }
        }

        private static func fixture<T: Decodable>(_ json: String) -> T {
            do { return try LibraryStore.feedDecoder.decode(T.self, from: Data(json.utf8)) } catch {
                preconditionFailure("Invalid catalog fixture: \(error)")
            }
        }

        private static let people: [Party] = fixture(
            #"[{"ref":"person:lena","kind":"person","name":"Lena Moreau","line":"From climbing"},{"ref":"person:sara","kind":"person","name":"Sara","line":"Next door"}]"#
        )

        @ViewBuilder private func sample(_ name: String) -> some View {
            switch Self.groups.first(where: { $0.components.contains(name) })?.name {
            case "Values": valueSamples(name)
            case "Building blocks": buildingBlockSamples(name)
            case "Thread": threadSamples(name)
            case "Answer blocks": answerBlockSamples(name)
            case "Asks": askSamples(name)
            case "Settings": settingsSamples(name)
            case "Aura": auraSamples(name)
            case "Ask parts": askPartSamples(name)
            default: additionalSample(name)
            }
        }

        @ViewBuilder private func valueSamples(_ name: String) -> some View {
            switch name {
            case "Palette":
                section("Colour") {
                    swatches([
                        ("bg", Palette.bg), ("card", Palette.card), ("tile", Palette.tile), ("paper", Palette.paper),
                        ("line", Palette.line), ("fg", Palette.fg), ("muted", Palette.muted), ("faint", Palette.faint),
                        ("flag", Palette.flag), ("ai", Palette.ai), ("ok", Palette.ok), ("on", Palette.on),
                        ("tint", Palette.tint), ("glass", Palette.glass), ("wash", Palette.wash),
                    ])
                }
            case "AuraSetting":
                section("The aura's ten colours") { swatches(AuraSetting.choices.map { ($0.name, $0.color) }) }
            case "Typography":
                section("Type") {
                    Text("Sara Lindqvist").font(.profileName)
                    Text("Reservation for four").font(.header)
                    Text("Lunch with Julien").font(.rowTitle)
                    Text("Sunday at 10:00, if that still works for you.").font(.body15)
                    Text("Two replies since Friday").font(.line).foregroundStyle(Palette.muted)
                    Text("Earlier").font(.heading).foregroundStyle(Palette.muted)
                    Text("14:18 · WhatsApp").font(.meta).foregroundStyle(Palette.faint)
                }
            case "Metrics":
                section("Radius: control 12, block 18, sheet 22, button a full pill") {
                    HStack(spacing: Metrics.Spacing.m) {
                        ForEach([Metrics.Radius.control, Metrics.Radius.block, Metrics.Radius.sheet], id: \.self) { r in
                            RoundedRectangle(cornerRadius: r).fill(Palette.card).frame(height: Self.sample)
                        }
                        Capsule().fill(Palette.card).frame(height: Self.sample)
                    }
                }
            default: EmptyView()
            }
        }

        @ViewBuilder private func buildingBlockSamples(_ name: String) -> some View {
            switch name {
            case "PillStyle":
                section("Buttons: filled, quiet, done, busy, disabled") {
                    Button("Full width") {}.buttonStyle(.pill(.filled, size: .large))
                    Button("Row") {}.buttonStyle(.pill(.quiet, size: .row))
                    Button("Tile") {}.buttonStyle(.pill(.filled, size: .tile))
                    HStack {
                        Button("Yes") {}.buttonStyle(.pill(.filled, size: .compact))
                        Button("No") {}.buttonStyle(.pill(.quiet, size: .compact))
                        Button {
                        } label: {
                            Image(systemName: "checkmark")
                        }.buttonStyle(.pill(.done, size: .compact))
                    }
                    HStack {
                        Button("Sending") {}.buttonStyle(.pill(.filled, size: .compact, isBusy: true))
                        Button("Later") {}.buttonStyle(.pill(.quiet, size: .compact)).disabled(true)
                    }
                }
            case "QuietChip":
                section("Chips") {
                    HStack {
                        QuietChip("Warmer") {}; QuietChip("Shorter", isMuted: true) {};
                        QuietChip("In French", isBusy: true) {}
                    }
                }
            case "StillRing":
                HStack {
                    StillRing(progress: 0.25); StillRing(progress: 0.5); StillRing(progress: 1)
                }
            case "NetworkMark":
                FlowLayout(spacing: Metrics.Spacing.m) {
                    ForEach(
                        [
                            "whatsapp", "imessage", "messenger", "instagram", "linkedin", "telegram", "line", "mail",
                            "contacts", "phone", "unknown",
                        ], id: \.self
                    ) {
                        NetworkMark(network: $0)
                    }
                }
            case "Glyph":
                let marks: [Glyph.Mark] = [
                    .search, .mic, .send, .close, .fold, .offline, .mac, .open, .tick, .bubble, .calendar, .pin, .doc,
                    .person, .undo, .back, .stop, .clock, .card, .wave, .life, .bank,
                ]
                FlowLayout(spacing: Metrics.Spacing.m) {
                    ForEach(Array(marks.enumerated()), id: \.offset) { _, mark in Glyph(mark, size: 24) }
                }
            case "ShimmerText":
                ShimmerText(text: Text("Looking at your calendar"))
            case "FlowLayout":
                FlowLayout(spacing: Metrics.Spacing.s) {
                    ForEach(["Sunday", "Saturday", "Neither"], id: \.self) { Text($0) }
                }
            case "CredentialField":
                ForEach(["email", "password", "phone_number", "2fa_code", "token", "username", "text"], id: \.self) {
                    kind in
                    CredentialField(label: kind, kind: kind, text: .constant("")).disabled(true)
                }
            case "DictationField":
                DictationField.catalogStates
                DictationField(prompt: "Ask Life", text: .constant("")).disabled(true)
                DictationField(prompt: "Ask Life", text: .constant("Sunday at 10:00"), send: {}, isCard: true).disabled(
                    true)
                DictationField(prompt: "Ask Life", text: .constant("Sunday at 10:00"), isCard: true, stop: {}).disabled(
                    true)
            case "LinkCard":
                ForEach(["maps.apple.com", "doctolib.fr", "example.test"], id: \.self) { host in
                    if let url = URL(string: "https://" + host) {
                        LinkCard(url: url, line: "Sunday", keyFact: "10:00").disabled(true)
                    }
                }
            default: EmptyView()
            }
        }

        @ViewBuilder private func threadSamples(_ name: String) -> some View {
            switch name {
            case "ThreadTurnQuestion":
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
            case "EarlierDraftRow":
                section("Earlier draft") { EarlierDraftRow(words: "Hi Lena, I'll be late, sorry!") }
            case "ReactionMark":
                section("Reactions: handed on, and the rating's three") {
                    HStack(spacing: Metrics.Spacing.l) {
                        ForEach(Reaction.allCases, id: \.self) { ReactionMark(reaction: $0).font(.header) }
                    }
                }
            case "RatingRow":
                section("How am I doing? Marks: bad, okay, good (one \"rated\" line); a tap on one closes the row") {
                    RatingRow()
                }
                ForEach(Reaction.rating, id: \.self) { RatingRow(picked: $0) }
            case "SentLine":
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
            case "HeldSeparator":
                section("Held asks") { HeldSeparator(text: "While you were in your meeting · 14:00 to 15:00") }
            case "NoticeBlock":
                section("Notice, and back") {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                        NoticeBlock(title: "Your Mac isn't answering · since 10:42", mark: .mac)
                        NoticeBlock(title: "You're offline · since 15:40", mark: .offline)
                        Text("Back · 2 sent").font(.line).foregroundStyle(Palette.muted)
                    }
                }
                NoticeBlock(title: "Back online", isSettled: true, mark: .tick)
            case "StepsLine":
                StepsLine(verb: "Looking at", what: "your calendar")
                StepsLine()
            case "ThreadItemRow":
                items
            case "ThinkingMark":
                ThinkingMark()
            case "ItemDisc":
                HStack {
                    ItemDisc(face: nil)
                    ItemDisc(face: .party(Self.people[0]))
                    ItemDisc(face: .initial("L"))
                    ItemDisc(face: .network("mail"))
                    ItemDisc(face: .symbol("house"))
                    ItemDisc(face: .mark(.pin))
                }
            case "MarkdownView":
                MarkdownView(text: "Sunday at **10:00**.\n\n- Bring a coat\n- Meet outside")
            default: EmptyView()
            }
        }

        @ViewBuilder private func answerBlockSamples(_ name: String) -> some View {
            switch name {
            case "ItemsBlock":
                items
            case "QuestionBlock":
                QuestionBlock(answers: ["Sunday", "Saturday"])
                QuestionBlock(answers: ["Sunday", "Saturday", "Neither"], recommended: "Sunday")
            case "DocumentBlock":
                DocumentBlock(title: "Reservation", lines: ["Sunday at 10:00"])
                DocumentBlock(title: "Invoice 214", lines: ["Physio, 3 sessions"], total: "180 €")
            case "TableBlock":
                TableBlock(columns: ["Day", "Time"], rows: [["Sunday", "10:00"]])
                TableBlock(columns: ["Bags", "Seed"], rows: [["#420", "3"], ["#455", "4"]], total: "7")
            case "PhraseBlock":
                PhraseBlock(text: "Où est la gare ?", mine: "Where is the station?")
            case "PlaceBlock":
                PlaceBlock(name: "Café Lune", address: "12 Rue Neuve, Lille")
            case "WhichPersonBlock":
                WhichPersonBlock(people: Self.people)
            case "LiveSettingsBlock":
                settings
            case "PicturesBlock":
                PicturesBlock.catalogSample
            default: EmptyView()
            }
        }

        @ViewBuilder private func askSamples(_ name: String) -> some View {
            switch name {
            case "AskCard":
                section("Ask card: plain, a spending stop, busy (on a wash, full bleed)") {
                    VStack(spacing: Metrics.Spacing.m) {
                        AskCard(
                            question: "Move lunch to Sunday?", why: "Julien can't do Saturday.",
                            answers: ["Yes", "No"], recommended: "Yes")
                        AskCard(
                            question: "Keep looking for a physio?", why: "Two places are still booked up.",
                            amounts: "About 1 € more · 1 € so far", answers: ["Keep looking", "Stop here"],
                            recommended: "Keep looking")
                        AskCard(
                            question: "Reply to Lena?", answers: ["Send", "Edit"], recommended: "Send", busy: "Send")
                    }
                    .padding(.horizontal, -Metrics.Spacing.l)
                }
                section("Ask card with its draft, in each app: WhatsApp, Messages, mail, sent") {
                    VStack(spacing: Metrics.Spacing.m) {
                        AskCard(
                            question: "Reply to Lena?", check: Self.draft("whatsapp"),
                            edits: ["Warmer", "Shorter", "In French"], answers: ["Send"], recommended: "Send"
                        )
                        AskCard(
                            question: "Reply to Lena?", check: Self.draft("imessage"), answers: ["Send"],
                            recommended: "Send")
                        AskCard(
                            question: "Send this to Helene?", check: Self.draft("mail", isMail: true),
                            answers: ["Send"], recommended: "Send")
                        if let sent = DraftBlock(check: Self.draft("whatsapp"), delivery: .sent, isBoxed: false) {
                            sent.padding(.horizontal, Metrics.Spacing.l)
                        }
                    }
                    .padding(.horizontal, -Metrics.Spacing.l)
                }
            case "DraftBlock":
                ForEach(["whatsapp", "imessage", "mail"], id: \.self) { channel in
                    let check = Self.draft(channel, isMail: channel == "mail")
                    ForEach(Array([DraftDelivery.notSent, .handed, .sent, .mayHaveGone].enumerated()), id: \.offset) {
                        _, phase in
                        DraftBlock(check: check, delivery: phase)
                    }
                }
            case "OfferBlock":
                OfferBlock(question: "Stop telling you about newsletters?")
            case "EditChips":
                section(#"A draft's quick edits: a tap ("edit:tap"), or his words ("edit:words")"#) {
                    EditChips(edits: ["Warmer", "Shorter", "In French"])
                }
                EditChips(edits: ["Warmer", "Shorter"], busy: "Shorter")
            case "AnswerPills":
                AnswerPills(answers: ["Yes", "No"], recommended: "Yes")
                AnswerPills(answers: ["Send", "Edit"], recommended: "Send", sends: "Send", busy: "Send")
                AnswerPills(
                    answers: ["Yes", "No"], recommended: "Yes", hasLater: false, isOneRow: true, disabled: ["No"])
            case "TellLifePill":
                ForEach(Array([AnswerPills.Tell.Phase.idle, .armed, .telling].enumerated()), id: \.offset) { _, phase in
                    TellLifePill(tell: .init(phase: phase, tap: {}))
                }
            default: EmptyView()
            }
        }

        @ViewBuilder private func settingsSamples(_ name: String) -> some View {
            switch name {
            case "SettingsBlock":
                settings
            case "SettingSwitchRow":
                switchRows
            case "SettingValueRow":
                valueRows
            case "PillRow":
                PillRow {
                    Button("Later") {}.buttonStyle(.pill(.quiet)); Button("Yes") {}.buttonStyle(.pill(.filled))
                }
            default: EmptyView()
            }
        }

        @ViewBuilder private func auraSamples(_ name: String) -> some View {
            switch name {
            case "AuraKnobs":
                AuraKnobs(aura: $aura, state: $state)
            case "EdgeView":
                EdgeView(state: state, aura: aura).frame(height: 200)
                AuraKnobs(aura: $aura, state: $state)
            default: EmptyView()
            }
        }

        @ViewBuilder private func askPartSamples(_ name: String) -> some View {
            switch name {
            case "AskSentence":
                AskSentence(markdown: "Move lunch to **Sunday**?")
                AskSentence(markdown: "She asked on Friday.", isMuted: true)
            case "AskFoot":
                AskFoot(text: "Yes: I move the booking to Sunday.")
            case "PersonCards":
                PersonCards(people: Self.people)
            case "PersonChips":
                PersonChips(people: Self.people + [.owner])
            case "NeedRows":
                NeedRows(rows: [
                    .init(glyph: .amount, text: "180 €", isFigure: true),
                    .init(glyph: .note, text: "Invoice 214", action: .copy("214", label: "Copy")),
                ])
            case "AmountBox":
                AmountBox(text: "180 €")
            case "SpendLine":
                SpendLine(line: "About 1 € more · 1 € so far")
            case "QRImage":
                QRImage(text: "catalog sample").frame(width: 168, height: 168)
            case "PayCodeBox":
                let check: Check = Self.fixture(
                    String(Self.cardJSON("whatsapp").dropLast())
                        + #","needs":[{"kind":"qr","line":"Payment code","source":"Invoice 214","payload":"catalog sample"}]}"#
                )
                if let code = check.payCode { PayCodeBox(code: code) }
            case "EventBox":
                EventBox(rows: [
                    .init(glyph: .note, text: "Lunch on Sunday"), .init(glyph: .note, text: "10:00 · Café Lune"),
                    .init(glyph: .note, text: "Reminders: 1 h before, 10 min before"),
                ])
            case "PlanSentence":
                PlanSentence(
                    steps: Self.fixture(
                        #"[{"by":"agent","text":"Find a table"},{"by":"owner","text":"Confirm the booking","when":"today"}]"#
                    ))
            case "ReadAlong":
                ReadAlong(clip: Self.fixture(#"{"text":"Sunday at ten, if that still works."}"#))
                ReadAlong(
                    clip: Self.fixture(
                        #"{"text":"Say hi to Kit","words":[[0,300,3],[400,600,3],[700,800,3],[900,1200,4]],"audio":{"jobId":"00000000-0000-4000-8000-000000000001","start":0,"end":1.2}}"#
                    )
                ).allowsHitTesting(false).disabled(true)
            default: EmptyView()
            }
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
                ("Tell Lena I'm late", .bubble, .undone("Deleted for both of you"), nil),
                ("Check the receipt", .search, .looking, nil),
                ("Old plan for Friday", .calendar, .outdated, "Sara wrote since"),
                ("Send the invoice", .bubble, .queued, "Goes when you're back"),
                ("Look for a flat", .search, .stopped, nil),
            ]
            return section("Thread item: every state; the first one unfolded") {
                VStack(spacing: Metrics.Spacing.xs) {
                    ForEach(Array(states.enumerated()), id: \.offset) { i, item in
                        ThreadItemRow(
                            title: item.0, state: item.2, icon: item.1, line: item.3, isOpen: opened.contains(i),
                            toggle: { if !opened.insert(i).inserted { opened.remove(i) } }
                        ) {
                            AskCard(
                                question: "Reply to Sara?", why: "She asked on Friday.", answers: ["Yes", "No"],
                                recommended: "Yes", isInItem: true)
                        }
                    }
                }
            }
        }

        /// A made-up card carrying a draft to Lena (or Helene, for mail), as the connector sends it.
        private static func draft(_ channel: String, isMail: Bool = false) -> Check {
            // The JSON is this file's own; it decodes or the catalog is wrong.
            guard
                let check = try? LibraryStore.feedDecoder.decode(
                    Check.self, from: Data(cardJSON(channel, isMail: isMail).utf8))
            else {
                preconditionFailure("the catalog's own card does not decode")
            }
            return check
        }

        /// That card's JSON, also a component link's default card (`ComponentLinkView`).
        static func cardJSON(_ channel: String, isMail: Bool = false, group: String = "decision") -> String {
            let who = #""sender":{"kind":"person","name":"Lena Moreau","ref":"person:inf_lena"}"#
            let recent =
                #"[{"at":"2026-11-25T09:00:00.000Z",\#(who),"text":"Are you still coming Sunday?"}]"#
            let draft =
                isMail
                ? #"{"to":"Helene","channel":"mail","from":"me@example.test","subject":"Re: Lease","text":"Signed, attached."}"#
                : #"{"to":"Lena","channel":"\#(channel)","text":"Yes, I'll be there by 10:15. Sorry!","recent":\#(recent)}"#
            return #"{"ref":"dec_catalog","group":"\#(group)","title":"Reply","question":"Send this?","asker":"desk","#
                + #""options":[],"clips":[],"likelyPeople":[],"links":[],"draft":\#(draft)}"#
        }

        private var settings: some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                section("Settings block: switches, value pills, a tick after a change") {
                    SettingsBlock {
                        switchRows
                        valueRows
                    }
                }
            }
        }

        @ViewBuilder private var switchRows: some View {
            SettingSwitchRow(title: "Face ID before Send", isOn: true)
            SettingSwitchRow(title: "Newsletters", isOn: false, isTicked: true)
        }

        @ViewBuilder private var valueRows: some View {
            SettingValueRow(title: "Monthly spend", choices: ["10 €", "25 €", "50 €"], selection: "25 €")
            SettingValueRow(
                title: "Monthly spend", choices: ["10 €", "25 €", "50 €"], selection: "50 €", isTicked: true)
        }
    }

    #Preview("Catalog") { CatalogView(page: "blocks") }
#endif
