#if DEBUG
    import AVFoundation
    import ImageIO
    import Incidents
    import LifeConnector
    import LifeUI
    import SwiftUI
    import UniformTypeIdentifiers
    import Wire

    extension CatalogView {
        var controlSamples: [Sample] {
            [
                Sample("Spinner") {
                    HStack {
                        Spinner(); Spinner(size: .small)
                    }
                },
                Sample("PageLoadingSkeleton") {
                    PageLoadingSkeleton(kind: .ask)
                    PageLoadingSkeleton(kind: .matter(title: "Renew the lease"))
                    PageLoadingSkeleton(kind: .profile(title: "Ana", party: nil))
                    PageLoadingSkeleton(kind: .chatList)
                },
                Sample("PairsOrStack") {
                    PairsOrStack(spacing: Metrics.Spacing.s) {
                        ForEach(["Yes", "No", "Not now"], id: \.self) {
                            Button($0) {}.buttonStyle(.pill(.quiet, size: .row))
                        }
                    }
                },
                Sample("PageLoadNotice") {
                    PageLoadNotice.unreachable {}
                    PageLoadNotice.failed {}
                },
                Sample("TextLink") { TextLink.label("Settings") },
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
                Sample("RowValue") { RowValue(text: "On") },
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
                        StateGlyph.ok; StateGlyph.done; StateGlyph.off; StateGlyph.flag; StateGlyph.busy; StateGlyph.cut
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
                Sample("DecorativeIconLabelStyle") {
                    Label("Calendar", systemImage: "calendar").labelStyle(.decorativeIcon)
                },
                Sample("DurationText") {
                    ForEach([40, 3480, 7080], id: \.self) { seconds in
                        Text(DurationText.string(.seconds(seconds), width: .wide))
                    }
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
                                ("On your computer", "Words appear when you pause."),
                                ("Instant", "Words appear as you speak."),
                            ],
                            chosen: chosen
                        ) { _ in }
                    }
                },
                Sample("SetupExample") {
                    ForEach(PhoneAccess.allCases, id: \.self) { SetupExample(access: $0) }
                },
                Sample("SetupDismissButton") { SetupDismissButton(label: "Dismiss") {} },
                Sample("AllSetInlineCard") { AllSetInlineCard {} },
                Sample("AirySetupRow") {
                    AirySetupRow(
                        access: .notifications,
                        subtitle: "Get a tap when something needs you",
                        isFlagged: false,
                        isApproved: false,
                        onToggle: {}
                    ) {
                        SetupPill(title: "Allow") {}
                    }
                },
                Sample("SkipAccessPill") { SkipAccessPill(title: "Not now") {} },
                Sample("SpringPressStyle") {
                    Button("Press") {}.buttonStyle(SpringPressStyle())
                },
                Sample("LaunchSplashOverlay") {
                    LaunchSplashOverlay(replayToken: 0).frame(height: 140)
                },
                Sample("OnboardingAmbientGlow") {
                    OnboardingAmbientGlow().frame(height: 120)
                },
                Sample("OnboardingHeroMark") {
                    HStack(spacing: Metrics.Spacing.l) {
                        OnboardingHeroMark(kind: .pair)
                        OnboardingHeroMark(kind: .access(.notifications))
                        OnboardingHeroMark(kind: .access(.microphone))
                    }
                },
                Sample("AllSetCelebrationMark") { AllSetCelebrationMark(isPresented: true) },
                Sample("OnboardingActionButton") {
                    OnboardingActionButton(title: "Allow") {}
                    OnboardingActionButton(title: "Allow", state: .loading) {}
                    OnboardingActionButton(title: "Allow", state: .approved) {}
                },
                Sample("OnboardingQuietButton") {
                    OnboardingQuietButton(title: "Not now") {}
                    OnboardingQuietButton(title: "Other options", look: .pill) {}
                },
                Sample("OnboardingProgressIndicator") {
                    OnboardingProgressIndicator(currentIndex: 2, totalCount: 6)
                },
                Sample("PairMenuBarInstruction") { PairMenuBarInstruction() },
                Sample("OnboardingPairStage") {
                    OnboardingPairStage(scannerState: .notAsked, errorMessage: nil) { Color.clear }
                },
                Sample("PairOtherOptionsSheet") { PairOtherOptionsSheet {} },
                Sample("OnboardingCompactPreview") {
                    ForEach([PhoneAccess.notifications, .location, .microphone, .health], id: \.self) {
                        OnboardingCompactPreview(access: $0)
                    }
                },
                Sample("OnboardingOptionCard") {
                    OnboardingOptionCard(title: "Omi", subtitle: "Worn as a necklace", isSelected: true, badge: nil) {}
                    OnboardingOptionCard(
                        title: "Limitless", subtitle: "Clipped on clothing", isSelected: false, badge: nil
                    ) {}
                },
                Sample("OnboardingNoteCard") {
                    OnboardingNoteCard(
                        icon: .shield,
                        title: "macbook-pro.local",
                        message: "End-to-end encrypted.\nYour data stays on your computer."
                    )
                },
                Sample("PageShell") { PageShellSample() },
                Sample("ChatLinkRow") {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                        ChatLinkRow(title: "Reply to Sam about Saturday", face: .network("whatsapp")) {}
                        ChatLinkRow(title: "Answer the notary about the shares", face: .network("gmail")) {}
                        ChatLinkRow(title: "Confirm 10 new people", face: .mark(.person)) {}
                        ChatLinkRow(title: "Name 6 new voices", face: .mark(.wave)) {}
                        ChatLinkRow(
                            title: "Lisbon trip: book the flight before prices go up on Friday",
                            face: .symbol("airplane")
                        ) {}
                        ChatLinkRow(
                            title: "Send invoice to Kit",
                            marker: .settled,
                            face: .mark(.bubble)
                        ) {}
                        ChatLinkRow(
                            title: "Renew the passport",
                            marker: .later,
                            face: .mark(.bubble)
                        ) {}
                    }
                },
                Sample("MatterSectionHeading") { MatterSectionHeading("Ending") },
                Sample("MatterBreadcrumbLink") { MatterBreadcrumbLink(title: "Watch repair") {} },
                Sample("MatterControlBar") {
                    MatterControlBar(
                        matterId: "matter_demo",
                        mover: .life,
                        detail: "Life prepares, you decide",
                        isOpen: true,
                        isBusy: false,
                        isDisabled: false,
                        failureReason: nil
                    ) {}
                },
                Sample("MatterWaitStrip") {
                    MatterWaitStrip(
                        expects: "Confirmation of quote and pickup day.",
                        detail: "From the shop · Life looks again Tomorrow 09:00"
                    )
                },
                Sample("MatterProof") {
                    if let closed = try? JSONDecoder.wire.decode(
                        Matter.Closed.self,
                        from: Data(
                            #"{"at":"2026-11-17T10:00:00Z","ending":"done","proof":"model","refs":[{"at":"2026-11-17T09:58:00Z","ref":"obs_demo"}]}"#
                                .utf8))
                    {
                        MatterProof(closed: closed)
                    }
                },
                Sample("MatterCodingStrip") {
                    if let agent = try? JSONDecoder.wire.decode(
                        RegisteredAgent.self,
                        from: Data(
                            #"{"id":"agt_c1","title":"Export button fix","status":"running","runtime":"pi","notes":"Added regression test.","wakesOn":[],"amber":[]}"#
                                .utf8))
                    {
                        MatterCodingStrip(
                            agent: agent, work: .init(agent: agent.id, lease: .running, lastResult: nil),
                            isOwnerHolding: false, openLink: nil)
                    }
                },
                Sample("MatterConversationList") {
                    MatterConversationList(
                        entries: [
                            Matter.Told(
                                at: Date(), words: "Keep the original crystal if still sealed.", kind: "redraft")
                        ],
                        formatTime: { _ in "Today 09:12" }
                    )
                },
                Sample("MatterStepRow") {
                    if let step = try? JSONDecoder.wire.decode(
                        MatterStep.self,
                        from: Data(
                            #"{"ref":"obs_1","at":"2026-12-03T10:00:00Z","day":"2026-12-03","kind":"to_do","text":"Approve service quote","quote":"Quote is $240"}"#
                                .utf8))
                    {
                        MatterStepRow(step: step)
                    }
                },
                Sample("MatterEvidenceRow") {
                    MatterEvidenceRow(
                        source: Matter.EvidenceSource(
                            at: Date(),
                            channel: "whatsapp",
                            quote: "Service takes 5 days.",
                            sourceRef: "msg:wa|1"
                        ),
                        formatTime: { _ in "Today 08:45" }
                    )
                },
            ] + devVariantSamples
        }

        private var devVariantSamples: [Sample] {
            #if DEV_VARIANT
                [
                    Sample("DevVariantBarPill") {
                        DevVariantBarPill().environment(DevVariantStore())
                    },
                    Sample("DevVariantRailButtons") {
                        VStack { DevVariantRailButtons() }.environment(DevVariantStore())
                    },
                ]
            #else
                []
            #endif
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

    private struct PageShellSample: View {
        var body: some View {
            PageShell {
                Text("Focus page content")
            }
            .frame(height: 200)
        }
    }
#endif
