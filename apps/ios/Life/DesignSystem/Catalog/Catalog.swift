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

        func section<Content: View>(_ title: String, @ViewBuilder _ content: () -> Content) -> some View {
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

        var items: some View {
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
