#if DEBUG
    import LifeThreadState
    import LifeUI
    import LifeWire
    import SwiftUI
    import Wire

    extension CatalogView {
        /// A made-up card carrying a draft to Lena (or Helene, for mail), as the connector sends it.
        /// Each network's draft through its sends, then three bubbles waiting and stopped after the first.
        @ViewBuilder static var draftsByDelivery: some View {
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
        @ViewBuilder static var draftsByPlace: some View {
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

        static let barStates: [DraftBarState] = [
            .writing, .suggesting, .open(failure: nil), .open(failure: "WhatsApp is down"), .redrafting,
            .busy(option: "no-reply"),
            .sending, .notSent("WhatsApp is down"),
            .notSent("Not sent: Google refused access", googleAddress: "ana@example.test"),
            .notSent("Not sent: Life isn’t allowed to use Messages on your computer", automationTarget: .messages),
            .mayHaveGone, .later(until: Date(timeIntervalSinceNow: 3600 * 20)),
            .scheduled(at: Date(timeIntervalSinceNow: 3600 * 20)),
        ]

        /// One bar state on the chat page, the card and the matter page.
        static func answerBars(_ state: DraftBarState) -> some View {
            ForEach([DraftView.Context.chat, .card, .matter], id: \.self) { context in
                answerBar(state, context: context)
            }
        }

        static func answerBar(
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

        var settings: some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                section("Settings block: switches, a tick after a change") {
                    SettingsBlock { switchRows }
                }
            }
        }

        /// One `SettingRow` per kind, on made-up settings shaped as `read_settings` sends them.
        /// Made-up settings as `read_settings` gives them.
        static var settingsSample: [Setting] {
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

        var settingRows: some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                ForEach(Self.settingsSample) { SettingRow(setting: $0, value: $0.value) { _ in } }
            }
        }

        @ViewBuilder var switchRows: some View {
            SettingSwitchRow(title: "Transcription", isOn: true)
            SettingSwitchRow(title: "Newsletters", isOn: false, isTicked: true)
        }
    }
#endif
