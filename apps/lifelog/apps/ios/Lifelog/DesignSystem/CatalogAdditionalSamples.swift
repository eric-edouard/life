#if DEBUG
    import Incidents
    import LifeConnector
    import SwiftUI

    extension CatalogView {
        var controlSamples: [Sample] {
            [
                Sample("Spinner") {
                    HStack {
                        Spinner(); Spinner(size: .small)
                    }
                },
                Sample("TextLink") {
                    TextLink("Settings", to: .page) {}
                    TextLink("Open site", to: .outside) {}
                },
                Sample("GroupedRowStyle") {
                    Button("Earlier") {}.buttonStyle(.groupedRow(at: 0, of: 2))
                    Button("Latest") {}.buttonStyle(.groupedRow(at: 1, of: 2, isChosen: true))
                },
                Sample("SegmentedChoice") {
                    ForEach([nil, "Day"] as [String?], id: \.self) { selected in
                        SegmentedChoice(
                            choices: ["Day", "Week"], selection: .constant(selected), title: { $0 },
                            icon: { _ in "calendar" }, detail: { _ in "2" })
                    }
                },
                Sample("Caps") { Caps("Earlier") },
                Sample("BadgedIcon") {
                    ForEach([0, 1, 100], id: \.self) {
                        BadgedIcon(title: "Inbox", symbol: "tray", count: $0, color: Palette.fg)
                    }
                },
                Sample("StateDot") {
                    HStack {
                        StateDot(color: Palette.ok); StateDot(color: Palette.ok, isLit: true)
                    }
                },
                Sample("CheckLines") {
                    CheckLines(lines: [
                        CheckLine(id: "1", text: "Found", mark: .passed),
                        CheckLine(id: "2", text: "Connecting", mark: .running),
                        CheckLine(id: "3", text: "Waiting", mark: .waiting),
                        CheckLine(id: "4", text: "No answer", mark: .failed),
                    ])
                },
                Sample("StateGlyph") {
                    HStack {
                        StateGlyph.ok; StateGlyph.off; StateGlyph.flag; StateGlyph.busy; StateGlyph.cut
                    }
                },
                Sample("StateMark") {
                    StateMark(glyph: .ok, word: "Works")
                    StateMark(glyph: .off, word: "Off")
                    StateMark(glyph: .flag, word: "No answer")
                    StateMark(glyph: .busy, word: "Asking")
                    StateMark(glyph: .cut, word: "Limited")
                },
                Sample("TapLine") {
                    ForEach(Array(Self.rowStates.enumerated()), id: \.offset) { _, state in
                        TapLine(state: state, detail: "Transcription")
                    }
                },
                Sample("Row") {
                    Self.rowSamples
                    Self.permissionSamples
                },
                Sample("Hairline") { Hairline() },
                Sample("RowMenu") {
                    RowMenu(title: "Low battery", choices: [(0, "Off"), (20, "Below 20%")], selection: 20) { _ in }
                },
                Sample("RowSwitch") {
                    RowSwitch(title: "Transcription", isOn: true) { _ in }
                    RowSwitch(title: "Transcription", isOn: false) { _ in }
                },
                Sample("RowButton") {
                    RowButton(title: "Allow") {}
                    RowButton(title: "Allow", isBusy: true) {}
                },
                Sample("RowGroup") {
                    RowGroup(label: "On the page") { Self.permissionSamples }
                    RowGroup(label: "On a sheet", surface: .sheet) { Self.rowSamples }
                },
                Sample("Field") {
                    Field(prompt: "Search", text: .constant(""), icon: "magnifyingglass").allowsHitTesting(false)
                    Field(prompt: "Ask Life", text: .constant("Lunch"), surface: .sheet, send: {}).allowsHitTesting(
                        false)
                },
                Sample("SheetHeader") {
                    NavigationStack {
                        VStack {
                            SheetHeader(title: "Settings") {}; SheetHeader {}
                        }
                    }
                    .frame(height: 180)
                },
                Sample("CloseItem") {
                    NavigationStack { Color.clear.toolbar { CloseItem {} } }.frame(height: 96)
                },
                Sample("TintPill") { TintPill(title: "Later") },
                Sample("ReactionBar") {
                    ReactionBar(reactions: Reaction.allCases.map(\.rawValue)) { _ in }
                },
                Sample("DecorativeIconLabelStyle") {
                    Label("Calendar", systemImage: "calendar").labelStyle(.decorativeIcon)
                },
                Sample("DurationText") {
                    ForEach([40, 3480, 7080], id: \.self) { DurationText(.seconds($0)) }
                },
            ]
        }

        var setupSamples: [Sample] {
            [
                Sample("HisAnswer") {
                    HisAnswer(words: "Later")
                    HisAnswer(words: "Tell me when the next appointment is ready.")
                },
                Sample("PendantPairingBox") {
                    ForEach(
                        [PendantPairing.looking, .pairing, .paired, .failed("The pendant did not answer.")], id: \.self
                    ) { phase in
                        PendantPairingBox(name: "Pendant", pairing: phase, battery: nil)
                    }
                    PendantPairingBox(name: "Pendant", pairing: .paired, battery: 80)
                },
                Sample("AppsBox") {
                    AppsBox(
                        rows: [
                            .init(network: "whatsapp", name: "WhatsApp", isTicked: true, state: .pick),
                            .init(network: "imessage", name: "Messages", isTicked: false, state: .pick),
                        ], buttonTitle: "Connect")
                    AppsBox(
                        rows: [
                            .init(network: "whatsapp", name: "WhatsApp", isTicked: false, state: .pick)
                        ], buttonTitle: "Later")
                    AppsBox(
                        rows: [
                            .init(network: "mail", name: "Mail", isTicked: true, state: .busy),
                            .init(network: "imessage", name: "Messages", isTicked: true, state: .on),
                            .init(network: "whatsapp", name: "WhatsApp", isTicked: true, state: .off("Offline")),
                        ], buttonTitle: nil)
                },
                Sample("SetupRow") {
                    let statuses: [PhoneAccess.Status] = [
                        .notAsked, .allowed, .half, .asked, .off, .skipped, .limited(.quiet),
                        .limited(.whileOpen), .limited(.approximate),
                    ]
                    ForEach(Array(statuses.enumerated()), id: \.offset) { i, status in
                        SetupRow(
                            access: .location, line: PhoneAccess.location.line(status), status: status, isOpen: i == 0,
                            toggle: {}
                        ) {
                            SetupPill(title: "Settings") {}
                        } detail: {
                            SetupExample(access: .location)
                        }
                    }
                },
                Sample("SetupPill") {
                    SetupPill(title: "Allow") {}
                    SetupPill(title: "Later", isFilled: false) {}
                    SetupPill(title: "Connecting", isBusy: true) {}
                },
                Sample("NumberedSteps") { NumberedSteps(steps: ["Open Settings", "Allow location"]) },
                Sample("ChoiceCards") {
                    ForEach([-1, 0], id: \.self) { chosen in
                        ChoiceCards(
                            options: [
                                ("On your Mac", "Words appear when you pause."),
                                ("Instant", "Words appear as you speak."),
                            ],
                            chosen: chosen
                        ) { _ in }
                    }
                },
                Sample("SetupExample") {
                    ForEach(PhoneAccess.allCases, id: \.self) { SetupExample(access: $0) }
                },
            ]
        }

        private static let rowStates: [RowState] = [
            .asking, .known, .saving, .saved, .refused("Not changed: the server did not answer"),
        ]

        static var rowSamples: some View {
            ForEach(Array(rowStates.enumerated()), id: \.offset) { i, state in
                Row(title: "Transcription", state: state) {
                    RowSwitch(title: "Transcription", isOn: i < 2) { _ in }
                }
            }
        }

        @ViewBuilder static var permissionSamples: some View {
            Row(title: "Location", detail: "Where things were said") { StateMark(glyph: .ok, word: "On") }
            Row(title: "Location", detail: "Where things were said") { RowButton(title: "Allow") {} }
            Row(title: "Location", detail: "Change it in iOS Settings") {
                StateMark(glyph: .flag, word: "Off")
                RowButton(title: "Open") {}
            }
        }
    }
#endif
