import LifeWire
import SwiftUI
import UIKit

/// Where the quoted conversation ends inside a request. A long quote can fill the whole viewport.
public struct DraftContextEnd: PreferenceKey {
    public static var defaultValue: Anchor<CGPoint>? { nil }
    public static func reduce(value: inout Anchor<CGPoint>?, nextValue: () -> Anchor<CGPoint>?) {
        value = nextValue() ?? value
    }
}

/// One draft, drawn the same wherever it shows (plan 2026-12-18-unified-draft, decision 8): the exact message he
/// approves, as a strip of the chat it goes into (decision 82): a header, Life's note or check line, the draft's bubbles
/// (or a mail's sheet), dashed on a wash of the platform's colour until he sends, then solid where they stand
/// (`DraftBubble`). While Life writes, its step shimmers in the first bubble; the words then sweep in and each next
/// message separates from the one before. Pure value inputs, so the notification extension draws it too, still.
/// `context` decides only the header and the recent strip: the card and the notification head it with the chat and its
/// last messages; the matter page with one quiet line; the chat page not at all, the chat being right there. What he can
/// do with it is its answer bar's (`DraftAnswerBar`). Kit decides what each line is (`chatLines`, `textRuns`,
/// `DraftDelivery`, `DraftDestination`); the look alone is the network's (`ChatLook`).
public struct DraftView: View {
    /// Where the draft is drawn.
    public enum Context: String, Sendable, CaseIterable {
        case chat, card, matter, notification
    }

    /// Which part of the draft to draw: `all`; or, for iPhone Duo open landscape, the chat it goes into (`context`: the
    /// head and the last messages, the left pane) apart from what goes (`outgoing`: the draft and its line, the right
    /// pane), each in the same look (SHARED-RULES §9).
    public enum Section: Sendable {
        case all, context, outgoing
    }

    /// Who it goes to as its head draws them.
    public struct Recipient: Sendable, Equatable {
        public let name: String
        /// The network's name ("iMessage", never the app's).
        public let network: String
        /// Who Life holds the chat to be: their face; nil draws initials.
        public let party: Party?
        /// The network's own link to the chat.
        public let openUrl: URL?

        public init(name: String, network: String, party: Party? = nil, openUrl: URL? = nil) {
            (self.name, self.network, self.party, self.openUrl) = (name, network, party, openUrl)
        }
    }

    /// The card it is (its files open by it); empty for a draft of words alone.
    public let card: String
    public let draft: RequestForOwner.Draft
    public let recipient: Recipient
    public let context: Context
    /// Where the send stands: a bubble that did not go is a draft again, one its network has wears its tick.
    public var delivery: DraftDelivery
    /// Life's quiet note over the draft ("Replaces an older draft").
    public var note: String?
    /// He wrote its words himself: its one provenance is "Your own words", in the header or the note, never both.
    public var isHandEdited: Bool
    /// His Send is under way: every bubble is solid at once.
    public var isSending: Bool
    /// How many bubbles their network confirmed, in order.
    public var confirmed: Int
    /// Bubbles already confirmed on closed `remainderOf` ancestors, drawn solid above this card's unsent bubbles.
    public var priorBubbles: [String]
    /// What Life is doing while it writes the draft; nil once it has words.
    public var step: String?
    /// What it could be about, when nothing obvious waits to be written (`DraftSuggestions`); nil for a draft.
    public var suggestions: [LifeBlock.Question.Answer]?
    /// His pick of one; nil while Life can't take it.
    public var pickSuggestion: ((String) -> Void)?
    /// How its words come to the page.
    public var reveal: DraftReveal
    /// Life's check line, in its flag tone ("Guess: …"), under the draft.
    public var check: String?
    /// Life changes it: the words it has stand, dimmed, until the new ones land.
    public var isRedrafting: Bool
    /// His hand edit, on a tap on bubble `i`; nil: a tap does nothing.
    public var edit: ((Int) -> Void)?
    /// The bubble he edits now, its words as he types them: the others stand aside.
    public var editing: Int?
    /// He says what Life should change: every bubble stands aside, whole.
    public var isAside: Bool
    /// The image of each photo or video, or a loader of it; none draws each as its tile, waiting.
    public var thumbnails: DraftThumbnails?
    /// On the chat page, how many of its bubbles the page already shows as messages: those leave the draft.
    public var landed: Int
    /// On the chat page, sent right after another message of his: its first bubble joins that one.
    public var continuesRun: Bool
    /// On paper of its own (the notification); on a page it sits on the page with no box.
    public var isBoxed: Bool
    /// The chat's own scroll, for a notification that cannot scroll; none on a page, which scrolls once, whole.
    public var maxChatHeight: CGFloat?
    /// Opens the draft's chat page ("See full chat", the head): only the app hands it, with the tapped source ID.
    public var openChat: ((String?) -> Void)?
    /// His own message in the draft's place: his words where its bubbles stand, their room kept.
    public var own: OwnMessage?
    public struct OwnMessage: Equatable, Sendable {
        public let words: [String]
        public let isGoing: Bool
        public init(words: [String], isGoing: Bool) { (self.words, self.isGoing) = (words, isGoing) }
    }
    /// The part drawn (`all` but on iPhone Duo's split card).
    public var section: Section = .all

    @Environment(\.calendar) var calendar
    @Environment(\.draftFileOpening) var opening
    @Environment(\.dynamicTypeSize) var dynamicTypeSize
    @State private var zoomScope = UUID()
    var zoomScopeID: UUID { zoomScope }

    /// A draft from its parts: the chat page's (`ChatPage.DraftCard`) and any other.
    public init(
        card: String, draft: RequestForOwner.Draft, recipient: Recipient, context: Context,
        delivery: DraftDelivery = .notSent, note: String? = nil, isHandEdited: Bool = false, isSending: Bool = false,
        confirmed: Int = 0, priorBubbles: [String] = [], step: String? = nil,
        suggestions: [LifeBlock.Question.Answer]? = nil, pickSuggestion: ((String) -> Void)? = nil,
        reveal: DraftReveal = .still,
        check: String? = nil, isRedrafting: Bool = false, edit: ((Int) -> Void)? = nil, editing: Int? = nil,
        isAside: Bool = false, thumbnails: DraftThumbnails? = nil, landed: Int = 0, continuesRun: Bool = false,
        isBoxed: Bool = false, maxChatHeight: CGFloat? = nil, openChat: ((String?) -> Void)? = nil,
        section: Section = .all,
        isGuessed: Bool = false
    ) {
        (self.card, self.draft, self.recipient, self.context) = (card, draft, recipient, context)
        self.isGuessed = isGuessed
        self.section = section
        (self.delivery, self.note, self.check, self.isRedrafting) = (delivery, note, check, isRedrafting)
        (self.isHandEdited, self.isSending, self.confirmed, self.priorBubbles) = (
            isHandEdited, isSending, confirmed, priorBubbles
        )
        (self.step, self.reveal) = (step, reveal)
        (self.suggestions, self.pickSuggestion) = (suggestions, pickSuggestion)
        (self.edit, self.thumbnails, self.landed, self.isBoxed) = (edit, thumbnails, landed, isBoxed)
        (self.editing, self.isAside) = (editing, isAside)
        (self.continuesRun, self.maxChatHeight, self.openChat) = (continuesRun, maxChatHeight, openChat)
    }

    /// A card's draft, its head and note from the card; nil for a card with no draft.
    public init?(
        requestForOwner: RequestForOwner, context: Context, delivery: DraftDelivery = .notSent,
        isRedrafting: Bool = false, edit: ((Int) -> Void)? = nil, thumbnails: DraftThumbnails? = nil,
        isBoxed: Bool = false, maxChatHeight: CGFloat? = nil, section: Section = .all,
        openChat: ((String?) -> Void)? = nil
    ) {
        guard let draft = requestForOwner.draft else { return nil }
        self.init(
            card: requestForOwner.ref, draft: draft, recipient: .of(requestForOwner), context: context,
            delivery: delivery, note: DraftView.note(of: requestForOwner), isHandEdited: requestForOwner.isHandEdited,
            isRedrafting: isRedrafting, edit: edit, thumbnails: thumbnails,
            isBoxed: isBoxed, maxChatHeight: maxChatHeight, openChat: openChat, section: section,
            isGuessed: requestForOwner.isRecipientGuessed)
    }

    /// Words alone, for a draft-ready push read without its card: its bubbles, dashed, to whom (empty: unknown, so no
    /// head), on which network.
    public init(words: [String], to: String, channel: String?, context: Context = .notification) {
        self.init(
            card: "", draft: RequestForOwner.Draft(to: to, channel: channel, words: words),
            recipient: Recipient(name: to, network: NetworkName.name(channel)), context: context)
    }

    /// The recipient is Life's guess: its head says so with a "~", its face is initials.
    var isGuessed = false

    /// Life's note on a card's draft: the older draft it replaces (his own words are its provenance, `isHandEdited`).
    public static func note(of requestForOwner: RequestForOwner) -> String? {
        requestForOwner.replaces != nil ? PhoneCopy.replacesOlderDraft : nil
    }

    private var provenance: DraftProvenance { DraftProvenance(isHandEdited: isHandEdited, isRedrafting: isRedrafting) }
    /// The matter page heads the draft with its provenance and the chat page shows its words alone; the card and the
    /// notification head it with its chat, so their note says it.
    var shownNote: String? {
        context == .chat || context == .matter ? note : provenance.note ?? note
    }

    /// True when bubble `i` is still dashed: solid only once confirmed or the whole send is `sent`.
    public static func isBubbleDrafted(bubble i: Int, delivery: DraftDelivery, confirmed: Int) -> Bool {
        if delivery == .sent { return false }
        if i < confirmed { return false }
        return delivery.isDrafted(bubble: i)
    }

    var look: ChatLook { ChatLook.of(draft.channel) }
    func isDrafted(bubble i: Int) -> Bool {
        Self.isBubbleDrafted(bubble: i, delivery: delivery, confirmed: confirmed)
    }
    var isDrafted: Bool { isDrafted(bubble: 0) }
    /// Nil while bubble `i` is a draft, or where it wears no foot; then whether its network has it.
    private func isConfirmed(bubble i: Int) -> Bool? { isDrafted(bubble: i) ? nil : i < confirmed || delivery == .sent }
    private var destination: DraftDestination {
        // The raw name: the destination puts the guess's "~ " on it once, for chat and mail alike.
        DraftDestination(
            draft: draft, name: recipient.name, network: draft.isMail ? nil : recipient.network, isGuessed: isGuessed)
    }
    var shownName: String { DraftDestination.shownName(recipient.name, isGuessed: isGuessed) }
    /// The chat page draws his side's column: the draft sits right, as his messages do.
    private var isOnHisSide: Bool { context == .chat }
    /// Per-bubble translations paired with chat draft bubbles; mail drafts show a single translation block below.
    private var hasInlineChatTranslations: Bool { !draft.isMail && !draft.bubbleWords.isEmpty }
    /// The translations of its bubbles that have one, in order (shown below mail drafts).
    var translations: [String] {
        draft.bubbleTranslations.compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter {
            !$0.isEmpty
        }
    }

    public var body: some View {
        VStack(alignment: isOnHisSide ? .trailing : .leading, spacing: Metrics.Spacing.xs) {
            header
            if draft.isMail {
                if showsOutgoing, !isNoteOverBubbles, let shownNote {
                    Text(shownNote).font(.line).foregroundStyle(Palette.muted)
                }
                if showsOutgoing { mail }
            } else if let maxChatHeight {
                ViewThatFits(in: .vertical) {
                    chat
                    ScrollView { chat }
                        .defaultScrollAnchor(.bottom)
                        .scrollEdgeEffectStyle(.soft, for: .vertical)
                }
                .frame(maxHeight: maxChatHeight)
                .fixedSize(horizontal: false, vertical: true)
            } else {
                chat
            }
            if showsOutgoing {
                if !hasInlineChatTranslations, !translations.isEmpty { mailTranslation }
                if let check {
                    Text(check).font(.line).foregroundStyle(Palette.flag)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.top, Metrics.Spacing.s)
                }
                under
            }
        }
        .padding(isBoxed ? Metrics.Spacing.l : Metrics.Spacing.zero)
        .frame(maxWidth: .infinity, alignment: isOnHisSide ? .trailing : .leading)
        .card(isBoxed ? Palette.paper : .clear)
        .motion(Motion.rise, value: delivery)
        .motion(Motion.standard, value: isRedrafting)
        .accessibilityElement(children: .contain)
    }

    // MARK: Header (by context)

    @ViewBuilder private var header: some View {
        switch context {
        case .card where recipient.name.isEmpty, .notification where recipient.name.isEmpty:
            // Words alone (a draft-ready push read without its card): no chat to head it.
            EmptyView()
        case .card where section == .outgoing, .notification where section == .outgoing:
            EmptyView()
        case .card, .notification:
            ChatHead(
                draft: draft, name: shownName, recipient: recipient, isGuessed: isGuessed, look: look,
                openChat: openChat
            )
            .padding(.bottom, Metrics.Spacing.s)
        case .matter:
            Text(provenance.headerLine(delivery: isSending ? .handed(bubbles: 1) : delivery))
                .font(.metaStrong).foregroundStyle(Palette.muted)
        case .chat:
            EmptyView()
        }
    }

    /// The card and the notification show the chat's last messages above the draft; the chat page and the matter
    /// page show none (the chat is right there, the matter is the minimal place).
    var showsRecent: Bool { (context == .card || context == .notification) && section != .outgoing }
    /// The note sits right over what goes when the chat's last messages, or a mail's thread line, show above it.
    var isNoteOverBubbles: Bool {
        showsRecent && (!draft.isMail || draft.mailSheet(isRecipientGuessed: isGuessed)?.thread != nil)
    }
    /// What goes (the draft, its note, its line) is drawn: all but Duo's left pane.
    private var showsOutgoing: Bool { section != .context }

    // MARK: Under the draft: that it went, away from its chat

    @ViewBuilder private var under: some View {
        switch delivery {
        case .partlySent(let sent, let of) where context == .notification:
            // The rest surely did not go. In the app its answer bar says why, with Send.
            Label {
                Text("\(sent) of \(of) sent · The rest not sent")
            } icon: {
                Glyph(.alert, size: 12)
            }.foregroundStyle(Palette.flag)
                .modifier(DeliveryLineStyle())
        case .sent, .notSent, .handed, .mayHaveGone, .partlySent:
            EmptyView()
        }
    }

    private func inlineTranslation(for i: Int) -> String? {
        guard hasInlineChatTranslations, draft.bubbleTranslations.indices.contains(i) else { return nil }
        return draft.bubbleTranslations[i]?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
    }

    // MARK: A chat

    private var chat: some View {
        let recentLines = showsRecent ? draft.chatLines(calendar: calendar) : []
        return VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            if !recentLines.isEmpty {
                VStack(alignment: .leading, spacing: Metrics.Spacing.compact) {
                    ForEach(recentLines.indices, id: \.self) { i in
                        line(recentLines[i])
                            .anchorPreference(key: DraftContextEnd.self, value: .bottom) {
                                i == recentLines.indices.last ? $0 : nil
                            }
                    }
                }
            }
            if showsOutgoing {
                // One shared outgoing chat draft composition across chat, card, matter and notification.
                ZStack(alignment: .topTrailing) {
                    let draftBubbles = OutgoingDraftStack(note: shownNote) { outgoingChatBubbles }
                    if let own {
                        // Its room only. `hidden()`, as `opacity(0)` leaves each bubble to VoiceOver.
                        draftBubbles.hidden()
                        ownBubbles(own).transition(.opacity)
                    } else {
                        draftBubbles.transition(.opacity)
                    }
                }
                .motion(Motion.standard, value: own)
                .padding(.top, recentLines.isEmpty ? Metrics.Spacing.zero : Metrics.Spacing.row)
            }
        }
    }

    /// His words as they go, solid once they went.
    private func ownBubbles(_ own: OwnMessage) -> some View {
        let run = DraftRunLayout(total: own.words.count, continuesRun: false)
        return OutgoingDraftStack {
            ForEach(Array(own.words.enumerated()), id: \.offset) { i, words in
                DraftBubble(look: look, isFirstOfRun: run.isFirst(at: i), isLastOfRun: run.isLast(at: i), isSolid: true)
                {
                    Text(
                        ChatFormattedText.attributed(
                            words, formatting: draft.formatting, channel: draft.channel, linkColour: Palette.ai)
                    ).font(.body15)
                }
                .opacity(own.isGoing ? Metrics.Opacity.pending : 1)
                .messageSide(isMine: true)
                .stands(as: "own: \(words)")
            }
        }
    }

    @ViewBuilder private var outgoingChatBubbles: some View {
        if let reaction = draft.reaction, let quoted = draft.quoted {
            // Nothing proves which of the last messages it is: the message reacted to shows apart, as Life stamped
            // it, the emoji on its corner.
            quote(quoted).padding(.top, Metrics.Spacing.s)
                .overlay(alignment: .bottomTrailing) {
                    Text(reaction).font(.line).padding(.horizontal, Metrics.Spacing.s).padding(
                        .vertical, Metrics.Spacing.hairlineGap
                    )
                    .pillFill(look.sent)
                    .offset(x: -Metrics.Spacing.s, y: Metrics.Spacing.m)
                }
                .padding(.bottom, Metrics.Spacing.m)
                .messageSide(isMine: true)
        } else {
            // As each path sends it: where a caption goes apart (iMessage), each file then the words; else the words
            // on the first file, then each next file alone. On the chat page, a bubble whose message landed leaves.
            let files = draft.files ?? []
            let priorCount = priorBubbles.count
            let leadingFileEntries =
                isCaptionApart ? (hasDraftPhotoGallery ? otherDraftFiles : indexedFiles(files[...])) : []
            let trailingFileEntries =
                !isCaptionApart ? (hasDraftPhotoGallery ? otherDraftFiles : indexedFiles(files.dropFirst())) : []
            let hasLeadingGallery = hasDraftPhotoGallery && isCaptionApart
            let leadingCount = priorCount + (hasLeadingGallery ? 1 : 0) + leadingFileEntries.count
            let hasPrimary = landed < 1
            let trailingOffset = leadingCount + (hasPrimary ? 1 : 0)
            let extraWords = Array(draft.bubbleWords.enumerated().dropFirst(max(1, landed)))
            let extraOffset = trailingOffset + trailingFileEntries.count
            let run = DraftRunLayout(
                total: extraOffset + extraWords.count,
                continuesRun: continuesRun || landed > 0
            )

            ForEach(Array(priorBubbles.enumerated()), id: \.offset) { index, bubble in
                DraftBubble(
                    look: look, isFirstOfRun: run.isFirst(at: index), isLastOfRun: run.isLast(at: index),
                    isSolid: true
                ) {
                    formattedBubbleText(bubble, mentions: []).font(.body15)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("Sent: \(bubble)")
                .stands(as: "bubble: \(bubble)")
                .transition(.identity)
            }

            if hasLeadingGallery {
                drafted(
                    draftPhotoGallery, isFirstOfRun: run.isFirst(at: priorCount),
                    isLastOfRun: run.isLast(at: priorCount)
                ).messageSide(isMine: true)
            }
            if !leadingFileEntries.isEmpty {
                fileBubbles(leadingFileEntries, startAt: priorCount + (hasLeadingGallery ? 1 : 0), in: run)
            }
            // One view from Life's first step to the message: what it holds changes, never the bubble. Named by its place in
            // the whole draft, as each next one is: once a send stopped partway, the first of the rest is not the first sent.
            if hasPrimary {
                copyable(
                    drafted(
                        draftContent, words: draft.bubbleWords.first,
                        isFirstOfRun: run.isFirst(at: leadingCount), isLastOfRun: run.isLast(at: leadingCount)
                    ),
                    draft.bubbleWords.first
                ).id(priorCount).transition(.identity)
            }
            if !trailingFileEntries.isEmpty {
                fileBubbles(trailingFileEntries, startAt: trailingOffset, in: run)
            }
            // Each next bubble whole, in order, as it goes: it separates from the one before, a beat later.
            ForEach(extraWords.map { (place: priorCount + $0.offset, entry: $0) }, id: \.place) { _, entry in
                let (i, bubble) = entry
                let position = extraOffset + i - max(1, landed)
                copyable(
                    drafted(
                        draftBubbleText(formattedBubbleText(bubble, mentions: []), index: i), bubble: i, words: bubble,
                        isFirstOfRun: run.isFirst(at: position), isLastOfRun: run.isLast(at: position)
                    ),
                    bubble
                )
                .appears(
                    .asymmetric(
                        insertion: .opacity.combined(with: .offset(y: -Metrics.Spacing.xl))
                            .animation(Motion.turn.delay(Double(i) * DraftReveal.beat)),
                        // Rewritten into fewer, it folds back into the one above; sent, its message took its place.
                        removal: isRedrafting
                            ? .opacity.combined(with: .offset(y: -Metrics.Spacing.xl)).animation(Motion.yields)
                            : .identity),
                    reduced: .asymmetric(insertion: Motion.fade, removal: .identity)
                )
                .zIndex(-Double(i))
            }
        }
    }

    @ViewBuilder private func line(_ line: RequestForOwner.Draft.ChatLine) -> some View {
        if let day = line.newDay {
            Text(SaidWords.day(day, timeZone: calendar.atZone(line.timeZone).timeZone))
                .font(.line).foregroundStyle(Palette.muted).frame(maxWidth: .infinity)
                .padding(.vertical, Metrics.Spacing.xs)
        }
        if let sender = line.sender {
            Text(sender.name).font(.heading).foregroundStyle(ChatLook.senders[sender.tone % ChatLook.senders.count])
                .padding(.leading, Metrics.Spacing.xs).padding(.top, Metrics.Spacing.xs)
        }
        MessageBubble(tone: line.isMine ? .washed : .theirs, look: look) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                if let file = line.file {
                    receivedFile(file)
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    // Its words, its time at their last line's foot (the prototype's `.tm`).
                    HStack(alignment: .lastTextBaseline, spacing: Metrics.Spacing.s) {
                        if let text = line.text {
                            Text(
                                ChatFormattedText.attributed(
                                    text, formatting: draft.formatting, channel: draft.channel,
                                    linkColour: Palette.ai
                                ))
                        }
                        Text(line.at.clock(in: calendar.atZone(line.timeZone).timeZone)).font(.meta).foregroundStyle(
                            Palette.muted)
                    }
                    if let text = line.text, !line.isMine { MessageTranslation(text: text) }
                }
            }
            .font(.body15)
        }
        .messageSide(isMine: line.isMine)
    }

    /// One bubble of his per file, in order, preserving each file's original index in `draft.files`.
    @ViewBuilder private func fileBubbles(
        _ files: [(index: Int, file: RequestForOwner.Draft.File)], startAt offset: Int, in run: DraftRunLayout
    ) -> some View {
        ForEach(Array(files.enumerated()), id: \.element.index) { step, entry in
            let position = offset + step
            drafted(
                opens(entry.index, entry.file) { draftFile(entry.index, entry.file) },
                isFirstOfRun: run.isFirst(at: position), isLastOfRun: run.isLast(at: position)
            )
            .messageSide(isMine: true)
        }
    }

    private var isCaptionApart: Bool {
        look.isCaptionApart && !(draft.files ?? []).isEmpty && !draft.bubbleWords.isEmpty
    }

    /// The draft's own bubble: its subject (a new issue's title), the message it replies to, its photos/first file, its words.
    @ViewBuilder private var draftContent: some View {
        if let suggestions {
            DraftSuggestions(suggestions: suggestions, look: look, pick: pickSuggestion)
        } else {
            messageContent
        }
    }

    private var messageContent: some View {
        let layout =
            draft.quoted != nil
            ? AnyLayout(BubbleHuggingColumn(spacing: Metrics.Spacing.xs))
            : AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.s))
        return layout {
            if let subject = draft.subject { Text(subject).font(.bodyBold) }
            if let quoted = draft.quoted { quote(quoted, onSent: !isDrafted) }
            if !isCaptionApart {
                if hasDraftPhotoGallery {
                    draftPhotoGallery
                } else if let file = draft.files?.first {
                    opens(0, file) { draftFile(0, file) }
                }
            }
            if !draft.bubbleWords.isEmpty { draftBubbleText(words, index: 0) }
        }
    }

    @ViewBuilder private func draftBubbleText(_ body: Text, index: Int) -> some View {
        let shown = DraftWords(
            text: body, reveal: reveal.after(index))
        if let translation = inlineTranslation(for: index) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                shown
                TranslationInset(ink: look.ink(isDrafted ? .washed : .sent)) { Text(translation) }
            }
        } else {
            shown
        }
    }

    /// The message a reply or a reaction is on, as Life stamped it: its sender as the network named them, its file, and
    /// its whole text, in the platform's quote (WhatsApp's with its bar).
    private func quote(_ quoted: RequestForOwner.Draft.Quoted, onSent: Bool = false) -> some View {
        let accent = onSent ? look.bar : look.accent
        return VStack(alignment: .leading, spacing: Metrics.Spacing.hairlineGap) {
            Text(draft.replacesMessage == nil ? quoted.sender : "Original message").font(.heading).foregroundStyle(
                accent)
            if let file = quoted.file { receivedFile(file).font(.line) }
            if !quoted.text.isEmpty {
                Text(quoted.text).font(.line).fixedSize(horizontal: false, vertical: true).opacity(
                    Metrics.Opacity.dim + Metrics.Opacity.faded)
            }
        }
        .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.xs)
        .padding(.leading, look.hasQuoteBar ? Metrics.Spacing.tight : Metrics.Spacing.zero)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(look.quoteTint, in: .rect(cornerRadius: Metrics.Radius.control))
        .overlay(alignment: .leading) { if look.hasQuoteBar { accent.frame(width: Metrics.Stroke.quoteBar) } }
        .clipShape(.rect(cornerRadius: Metrics.Radius.control))
    }

    /// His first bubble's words, rendered with the draft's approved formatting contract and mentions; held, they select.
    var words: Text {
        formattedBubbleText(draft.bubbleWords.first ?? "", mentions: draft.mentions ?? [])
    }

    private func formattedBubbleText(_ bubble: String, mentions: [RequestForOwner.Draft.Mention]) -> Text {
        let tone: BubbleTone = isDrafted ? .washed : .sent
        return Text(
            ChatFormattedText.attributed(
                bubble,
                formatting: draft.formatting,
                channel: draft.channel,
                linkColour: Palette.ai,
                mentions: mentions,
                mentionColour: look.mention(tone),
                showLinkDestinations: true
            ))
    }

    /// A bubble of a draft to copy (`sendBlocked`: Life can't send into its chat) with its copy mark: on his side
    /// (`leading`), placed as a message, each mark in one column just outside the room bubbles take and each row a tap
    /// target tall, so no two marks touch; inside a mail's sheet (`trailing`), beside its words. Any other bubble as it is.
    @ViewBuilder func copyable(
        _ bubble: some View, _ words: String?, beside edge: HorizontalEdge = .leading
    ) -> some View {
        let mark = words.map { CopyButton(text: $0, label: PhoneCopy.copyTheMessage) }
        switch (edge, draft.sendBlocked != nil ? mark : nil) {
        case (.leading, let mark?):
            bubble.frame(minHeight: Metrics.tapTarget)
                .messageSide(isMine: true, beside: mark.offset(x: -(Metrics.tapTarget + Metrics.Spacing.xs)))
        case (.leading, nil): bubble.messageSide(isMine: true)
        case (.trailing, let mark?):
            HStack(alignment: .top, spacing: Metrics.Spacing.xs) {
                bubble; mark
            }
        case (.trailing, nil): bubble
        }
    }

    /// A bubble of the draft (`bubble`, from 0), read as one message: what it is while it goes, then that it went.
    private func drafted(
        _ content: some View, bubble i: Int = 0, words: String? = nil,
        isFirstOfRun: Bool, isLastOfRun: Bool
    ) -> some View {
        let isConfirmed = isConfirmed(bubble: i)
        let said: String? = words.flatMap { words in isConfirmed.map { "\($0 ? "Sent" : "Sending"): \(words)" } }
        return DraftBubble(
            look: look, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun,
            isSolid: isConfirmed != nil,
            step: i == 0 ? step : nil, isChanging: isRedrafting, isAside: isAside || editing.map { $0 != i } ?? false,
            tap: edit.map { edit in { edit(i) } }
        ) { content.font(.body15) }
        .stands(as: "bubble: \(words ?? step ?? "file \(i)")")
        // As he types the bubble grows and shrinks softly; its words are there at once.
        .motion(Motion.standard, value: editing == i ? words : nil)
        .accessibilityAddTraits(editing == i ? .isSelected : [])
        .accessibilityElement(children: said == nil ? .contain : .ignore)
        .accessibilityLabel(said ?? "", isEnabled: said != nil)
    }

}

/// A draft card's head: the face, who it goes to (Life's guess with a "~", no more) on which network, and, when the
/// chat has a link of its network's, the arrow that opens it there.
private struct ChatHead: View {
    let draft: RequestForOwner.Draft
    let name: String
    let recipient: DraftView.Recipient
    let isGuessed: Bool
    let look: ChatLook
    /// Opens its chat page (P5): the head's tap, and its menu beside Open in <app>; none where nothing can push a page.
    let openChat: ((String?) -> Void)?

    @Environment(\.openURL) private var openURL
    @Environment(\.draftFileOpening) private var opening
    @State private var zoomScope = UUID()
    var zoomScopeID: UUID { zoomScope }
    /// The system took no app for the chat's link: said under the head.
    @State private var isUnopened = false

    var body: some View {
        let url = recipient.openUrl
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            head(url)
            if isUnopened { Text(GlanceCopy.couldnTOpenTheChat).font(.line).foregroundStyle(Palette.flag) }
        }
        .motion(Motion.standard, value: isUnopened)
    }

    private func head(_ url: URL?) -> some View {
        let headID = "\(zoomScope.uuidString)-head"
        let fullID = "\(zoomScope.uuidString)-full"
        return HStack(spacing: Metrics.Spacing.m) {
            if let openChat {
                let button = Button {
                    openChat(opening?.namespace != nil ? headID : nil)
                } label: {
                    who
                }
                .buttonStyle(.plain).accessibilityHint("Opens the chat")
                if let ns = opening?.namespace {
                    button.matchedTransitionSource(id: headID, in: ns)
                } else {
                    button
                }
            } else {
                who
            }
            Spacer(minLength: 0)
            if let openChat, !draft.isMail {
                let button = Button(PhoneCopy.seeFullChat) { openChat(opening?.namespace != nil ? fullID : nil) }
                    .font(.metaStrong)
                    .foregroundStyle(look.accent)
                    .frame(minHeight: Metrics.tapTarget)
                    .contentShape(.rect)
                    .buttonStyle(.plain)
                if let ns = opening?.namespace {
                    button.matchedTransitionSource(id: fullID, in: ns)
                } else {
                    button
                }
            }
            if let url {
                Button {
                    open(url)
                } label: {
                    arrow
                }
                .buttonStyle(.plain).accessibilityLabel(UICopy.openChat(NetworkName.app(recipient.network)))
            } else if let openChat, draft.isMail {
                let button = Button {
                    openChat(opening?.namespace != nil ? fullID : nil)
                } label: {
                    arrow
                }
                .buttonStyle(.plain).accessibilityLabel(PhoneCopy.seeFullChat)
                if let ns = opening?.namespace {
                    button.matchedTransitionSource(id: fullID, in: ns)
                } else {
                    button
                }
            }
        }
    }

    /// The face and who it goes to, on which network.
    private var who: some View {
        HStack(spacing: Metrics.Spacing.m) {
            if !isGuessed, let party = recipient.party {
                Face(party: party, size: Metrics.disc)
            } else {
                Face(name: name, kind: recipient.party?.kind, size: Metrics.disc)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(name).font(.rowTitle).foregroundStyle(Palette.fg)
                // The network's name ("iMessage"), never the app's ("Messages"); mail with its mark, its subject in the
                // sheet's own row.
                HStack(spacing: Metrics.Spacing.xs) {
                    if draft.isMail { Glyph(.mail, size: Metrics.Chat.badge) }
                    Text(recipient.network)
                }
                .font(.line).foregroundStyle(Palette.muted)
            }
        }
        .contentShape(.rect)
    }

    private var arrow: some View {
        Glyph(.open, size: 18).foregroundStyle(look.accent)
            .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
            .background(look.accent.opacity(Metrics.Opacity.wash), in: .circle)
    }

    private func open(_ url: URL) {
        isUnopened = false
        openURL(url) { isUnopened = !$0 }
    }
}
