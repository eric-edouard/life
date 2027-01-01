import LifeWire
import SwiftUI
import Translation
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

    @Environment(\.calendar) private var calendar
    @Environment(\.draftFileOpening) private var opening
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var zoomScope = UUID()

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
    private var isGuessed = false

    /// Life's note on a card's draft: the older draft it replaces (his own words are its provenance, `isHandEdited`).
    public static func note(of requestForOwner: RequestForOwner) -> String? {
        requestForOwner.replaces != nil ? PhoneCopy.replacesOlderDraft : nil
    }

    private var provenance: DraftProvenance { DraftProvenance(isHandEdited: isHandEdited, isRedrafting: isRedrafting) }
    /// The matter page heads the draft with its provenance and the chat page shows its words alone; the card and the
    /// notification head it with its chat, so their note says it.
    private var shownNote: String? {
        context == .chat || context == .matter ? note : provenance.note ?? note
    }

    /// True when bubble `i` is still dashed: solid only once confirmed or the whole send is `sent`.
    public static func isBubbleDrafted(bubble i: Int, delivery: DraftDelivery, confirmed: Int) -> Bool {
        if delivery == .sent { return false }
        if i < confirmed { return false }
        return delivery.isDrafted(bubble: i)
    }

    private var look: ChatLook { ChatLook.of(draft.channel) }
    private func isDrafted(bubble i: Int) -> Bool {
        Self.isBubbleDrafted(bubble: i, delivery: delivery, confirmed: confirmed)
    }
    private var isDrafted: Bool { isDrafted(bubble: 0) }
    /// Nil while bubble `i` is a draft, or where it wears no foot; then whether its network has it.
    private func isConfirmed(bubble i: Int) -> Bool? { isDrafted(bubble: i) ? nil : i < confirmed || delivery == .sent }
    private var destination: DraftDestination {
        // The raw name: the destination puts the guess's "~ " on it once, for chat and mail alike.
        DraftDestination(
            draft: draft, name: recipient.name, network: draft.isMail ? nil : recipient.network, isGuessed: isGuessed)
    }
    private var shownName: String { DraftDestination.shownName(recipient.name, isGuessed: isGuessed) }
    /// The chat page draws his side's column: the draft sits right, as his messages do.
    private var isOnHisSide: Bool { context == .chat }
    /// Per-bubble translations paired with chat draft bubbles; mail drafts show a single translation block below.
    private var hasInlineChatTranslations: Bool { !draft.isMail && !draft.bubbleWords.isEmpty }
    /// The translations of its bubbles that have one, in order (shown below mail drafts).
    private var translations: [String] {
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
    private var showsRecent: Bool { (context == .card || context == .notification) && section != .outgoing }
    /// The note sits right over what goes when the chat's last messages, or a mail's thread line, show above it.
    private var isNoteOverBubbles: Bool {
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

    private var mailTranslation: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            Text(PhoneCopy.translation)
                .font(.metaStrong)
                .foregroundStyle(Palette.muted)
            // One paragraph per bubble, as they go.
            Text(translations.joined(separator: "\n\n"))
                .font(.body15)
                .foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(Metrics.Spacing.m)
        .background(Palette.paper, in: .rect(cornerRadius: Metrics.Radius.control))
        .padding(.top, Metrics.Spacing.s)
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
                    OutgoingDraftStack(note: shownNote) {
                        outgoingChatBubbles
                    }
                    .opacity(own == nil ? 1 : 0).allowsHitTesting(own == nil)
                    // Each bubble is an element of its own, which hiding what is around it leaves to VoiceOver.
                    .accessibilityElement(children: own == nil ? .contain : .ignore)
                    .accessibilityHidden(own != nil)
                    if let own { ownBubbles(own).transition(.opacity) }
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

    private func indexedFiles(_ slice: ArraySlice<RequestForOwner.Draft.File>)
        -> [(index: Int, file: RequestForOwner.Draft.File)]
    {
        zip(slice.indices, slice).map { (index: $0, file: $1) }
    }

    private var draftPhotos: RequestMediaGallery {
        RequestMediaGallery.draftPhotos(card: card, files: draft.files)
    }

    private var hasDraftPhotoGallery: Bool { !draftPhotos.isEmpty }

    private var otherDraftFiles: [(index: Int, file: RequestForOwner.Draft.File)] {
        (draft.files ?? []).enumerated().compactMap { index, file in
            file.isPhoto ? nil : (index: index, file: file)
        }
    }

    private var draftPhotoGallery: some View {
        RequestMediaGalleryView(
            gallery: draftPhotos,
            thumbnails: thumbnails,
            namespace: opening?.namespace,
            zoomPrefix: "\(zoomScope)/gallery",
            onOpen: opening.map { opening in
                { items, initialIndex, zoomID in
                    let photoItems = items.compactMap { item -> DraftPhotoItem? in
                        guard case .draftFile(_, let originalIndex) = item.source else { return nil }
                        return DraftPhotoItem(index: originalIndex, name: item.name)
                    }
                    guard !photoItems.isEmpty else { return }
                    if let openPhotos = opening.openPhotos {
                        openPhotos(card, photoItems, initialIndex, zoomID)
                    } else if photoItems.indices.contains(initialIndex) {
                        let picked = photoItems[initialIndex]
                        opening.open(card, picked.index, picked.name, zoomID)
                    }
                }
            }
        )
    }

    /// A file of the draft: a photo or a video as its thumbnail (`GET /files/<card>/<n>`), anything else its chip.
    @ViewBuilder private func draftFile(_ index: Int, _ file: RequestForOwner.Draft.File) -> some View {
        if file.isPhoto || file.isVideo, !card.isEmpty {
            DraftThumb(
                source: .draftFile(card: card, index: index), name: file.name, isVideo: file.isVideo,
                loader: thumbnails)
        } else {
            fileRow(file.name, size: file.size, glyph: file.glyph)
        }
    }

    @ViewBuilder private func receivedFile(_ file: RequestForOwner.Draft.Recent.File) -> some View {
        let shown: AnyView =
            if let token = file.token, file.kind == .photo || file.kind == .video {
                AnyView(
                    DraftThumb(
                        source: .chatFile(token: token), name: file.name, isVideo: file.kind == .video,
                        loader: thumbnails))
            } else {
                AnyView(fileRow(file.name, size: file.size, glyph: file.kind.glyph))
            }
        if let token = file.token, let opening, let open = opening.openChat {
            let id = "\(zoomScope)/\(token)"
            Button {
                open(token, file.name, id)
            } label: {
                shown
            }.buttonStyle(.plain).matchedTransitionSource(id: id, in: opening.namespace)
        } else {
            shown
        }
    }

    /// A file of the draft: where the app draws it, a tap opens it full page, growing from it.
    @ViewBuilder private func opens(
        _ index: Int, _ file: RequestForOwner.Draft.File, @ViewBuilder _ content: () -> some View
    ) -> some View {
        if let opening, !card.isEmpty {
            let id = "\(zoomScope)/file\(index)"
            Button {
                if file.isPhoto, let openPhotos = opening.openPhotos {
                    let photos = (draft.files ?? []).enumerated().compactMap { offset, candidate -> DraftPhotoItem? in
                        candidate.isPhoto ? DraftPhotoItem(index: offset, name: candidate.name) : nil
                    }
                    if photos.count > 1, let initialIndex = photos.firstIndex(where: { $0.index == index }) {
                        openPhotos(card, photos, initialIndex, id)
                        return
                    }
                }
                opening.open(card, index, file.name, id)
            } label: {
                content()
            }
            .buttonStyle(.plain).accessibilityHint("Opens it")
            .matchedTransitionSource(id: id, in: opening.namespace)
        } else {
            content()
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
    private var words: Text {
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
    @ViewBuilder private func copyable(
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

    // MARK: Mail

    @ViewBuilder private var mail: some View {
        let sheet = draft.mailSheet(isRecipientGuessed: isGuessed)
        if showsRecent, let thread = sheet?.thread {
            let who = Text(thread.sender).foregroundStyle(Palette.fg).bold()
            let when =
                thread.at.map {
                    " · "
                        + $0.formatted(
                            Date.FormatStyle(timeZone: calendar.atZone(thread.timeZone).timeZone).day().month(
                                .abbreviated))
                } ?? ""
            Text("\(who)\(when) · \(thread.text)").font(.line).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
                .anchorPreference(key: DraftContextEnd.self, value: .bottom) { $0 }
            if isNoteOverBubbles, let shownNote {
                // Under the mail it answers, right over his outgoing sheet: it names his mail, never theirs.
                Text(shownNote).font(.line).foregroundStyle(Palette.muted).padding(.top, Metrics.Spacing.s)
            }
        }
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(sheet?.fields ?? [], id: \.label) { field in
                mailFieldRow(field)
            }
            if !draft.bubbleWords.isEmpty {
                copyable(
                    words.font(.body15).padding(.top, Metrics.Spacing.optical).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading),
                    draft.bubbleWords.first, beside: .trailing)
            }
            if hasDraftPhotoGallery {
                draftPhotoGallery
                ForEach(otherDraftFiles, id: \.index) { entry in
                    opens(entry.index, entry.file) {
                        if entry.file.isVideo, !card.isEmpty {
                            draftFile(entry.index, entry.file)
                        } else {
                            mailFileChip(entry.file)
                        }
                    }
                }
            } else {
                ForEach(Array((draft.files ?? []).enumerated()), id: \.offset) { index, file in
                    opens(index, file) {
                        if file.isPhoto || file.isVideo, !card.isEmpty {
                            draftFile(index, file)
                        } else {
                            mailFileChip(file)
                        }
                    }
                }
            }
        }
        .beingRewritten(isRedrafting)
        .foregroundStyle(Palette.fg).padding(Metrics.Spacing.content).frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.glass, in: .rect(cornerRadius: Metrics.Radius.control))
        .overlay {
            if isDrafted {
                // The same dashes as a chat's draft: Life's own look takes `fg`, softened.
                RoundedRectangle(cornerRadius: Metrics.Radius.control).strokeBorder(
                    look.accent.opacity(Metrics.Opacity.earlier), style: ChatLook.dashed)
            }
        }
    }

    // MARK: Parts

    private func mailFileChip(_ file: RequestForOwner.Draft.File) -> some View {
        Label(
            "\(file.name) · \(file.size.formatted(.byteCount(style: .file)))",
            systemImage: file.glyph
        )
        .font(.line)
        .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
        .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.control))
    }

    private func fileRow(_ name: String, size: Int?, glyph: String) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            Image(systemName: glyph).frame(width: Metrics.ratingMark, height: Metrics.ratingMark)
                .background(look.quoteTint, in: .rect(cornerRadius: Metrics.Radius.control))
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                Text(name).fontWeight(.semibold)
                if let size {
                    Text(size.formatted(.byteCount(style: .file))).font(.line).opacity(
                        Metrics.Opacity.faded + Metrics.Opacity.earlier)
                }
            }
        }
    }

    @ViewBuilder private func mailFieldRow(_ field: RequestForOwner.MailSheet.Field) -> some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: Metrics.Spacing.hairlineGap) {
                Text(field.label).foregroundStyle(Palette.muted)
                Text(field.value).fontWeight(field.isBold ? .semibold : nil)
            }
            .font(.line)
        } else {
            HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m) {
                Text(field.label)
                    .foregroundStyle(Palette.muted)
                    .frame(minWidth: Metrics.Chat.rowFace, alignment: .leading)
                    .fixedSize(horizontal: true, vertical: false)
                Text(field.value).fontWeight(field.isBold ? .semibold : nil)
            }
            .font(.line)
        }
    }
}

extension DraftView.Recipient {
    /// A card's recipient: the chat as its head names it, the face of whoever Life holds the chat to be.
    public static func of(_ requestForOwner: RequestForOwner) -> Self {
        let draft = requestForOwner.draft
        let network = requestForOwner.head?.network ?? NetworkName.name(draft?.channel)
        let name =
            requestForOwner.isRecipientGuessed
            ? requestForOwner.networkIdentity?.shownName ?? draft?.to ?? ""
            : requestForOwner.head?.name ?? draft?.to ?? ""
        return Self(
            name: name, network: network,
            party: requestForOwner.draftParty,
            openUrl: requestForOwner.networkIdentity?.openUrl)
    }
}

/// A photo's or a video's thumbnail where a draft draws it, or a loader of it: the chat page and the card page load
/// chat files by their token (`form=thumb`) and a draft's own files by card and index (`GET /files/<card>/<n>?form=thumb`,
/// a video's poster frame; none where the host can't make one, a Windows PC without ffmpeg); the
/// notification hands none and each tile waits, drawn at its final size.
public struct DraftThumbnails {
    public enum Source: Hashable, Sendable {
        case chatFile(token: String)
        case draftFile(card: String, index: Int)
        case requestFile(id: String)
        case reviewFile(card: String, index: Int, sha256: String)

        /// Its key in `Thumbnails`: a chat file's shares its chat bubble's.
        var key: String? {
            switch self {
            case .chatFile(let token): token
            case .draftFile(let card, let index): "\(card)/\(index)"
            case .requestFile, .reviewFile: nil
            }
        }
    }

    public let load: @MainActor (Source) async -> UIImage?

    @preconcurrency public init(load: @escaping @MainActor (Source) async -> UIImage?) { self.load = load }
}

/// One thumbnail, at its final size from the start (a row never grows when its picture lands): the picture once loaded,
/// a video with its play mark; its file's name for VoiceOver ("Photo", as Life names a file with none).
private struct DraftThumb: View {
    let source: DraftThumbnails.Source
    let name: String
    let isVideo: Bool
    let loader: DraftThumbnails?
    /// With its key: a tile reused for another file never keeps the last one's picture.
    @State private var loaded: (source: DraftThumbnails.Source, image: UIImage)?
    /// Decoded once while the app runs (`Thumbnails`): drawn at once when the tile comes back.
    private var image: UIImage? {
        loaded.flatMap { $0.source == source ? $0.image : nil } ?? source.key.flatMap { Thumbnails.image($0) }
    }

    var body: some View {
        ZStack {
            Palette.tint
            if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Glyph(isVideo ? .play : .photo, size: Metrics.Chat.badge).foregroundStyle(Palette.muted)
            }
            if isVideo, image != nil {
                Glyph(.play, size: Metrics.Chat.badge).foregroundStyle(Palette.fg)
            }
        }
        .frame(width: Metrics.attachTile, height: Metrics.attachTile)
        .clipShape(.rect(cornerRadius: Metrics.Radius.control))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
        .task(id: source) {
            guard image == nil, let loader,
                let image = await loader.load(source)
            else { return }
            if let key = source.key { Thumbnails.keep(image, for: key) }
            loaded = (source, image)
        }
    }
}

/// One photo entry of a draft for swipe paging across related draft images.
public struct DraftPhotoItem: Sendable, Equatable {
    public let index: Int
    public let name: String

    public init(index: Int, name: String) {
        self.index = index
        self.name = name
    }
}

/// What a tap on a draft's file does where the app draws it (the notification's draft opens none): opens the
/// `index`th file of card `card` full page, growing from the view `zoomFrom` names in `namespace`.
public struct DraftFileOpening {
    public let open: (_ card: String, _ index: Int, _ name: String, _ zoomFrom: String) -> Void
    public let namespace: Namespace.ID
    public let openChat: ((_ token: String, _ name: String, _ zoomFrom: String) -> Void)?
    public let openPhotos:
        ((_ card: String, _ items: [DraftPhotoItem], _ initialIndex: Int, _ zoomFrom: String) -> Void)?

    public init(
        open: @escaping (_ card: String, _ index: Int, _ name: String, _ zoomFrom: String) -> Void,
        namespace: Namespace.ID,
        openChat: ((_ token: String, _ name: String, _ zoomFrom: String) -> Void)? = nil,
        openPhotos: ((_ card: String, _ items: [DraftPhotoItem], _ initialIndex: Int, _ zoomFrom: String) -> Void)? =
            nil
    ) {
        self.open = open
        self.namespace = namespace
        self.openChat = openChat
        self.openPhotos = openPhotos
    }
}

extension EnvironmentValues {
    @Entry public var draftFileOpening: DraftFileOpening?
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

extension FileKind {
    /// Its glyph in a chat's file bubble.
    fileprivate var glyph: String {
        switch self {
        case .photo: "photo"
        case .video: "video"
        case .audio: "waveform"
        case .pdf, .document, .unknown: "doc"
        }
    }
}

extension RequestForOwner.Draft.File {
    fileprivate var glyph: String { isPhoto ? "photo" : isVideo ? "video" : "doc" }
    fileprivate var isVideo: Bool { mime?.hasPrefix("video/") ?? false }
}

/// Apple's on-device Translation, the app's one door to it, both ways: a message into his language (`MessageTranslation`),
/// his words into a chat's and back (the composer). The words never leave the phone. It translates only between
/// languages the phone already holds; else it throws.
public enum OnDeviceTranslation {
    public static func translate(_ text: String, from source: Locale.Language, to target: Locale.Language) async throws
        -> String
    {
        try await TranslationSession(installedSource: source, target: target).translate(text).targetText
    }
}

extension View {
    /// Once `pair` is set, the system's own prompt asks him to download its languages for Translation (nothing when
    /// they are there); then `done`, downloaded or not. The one door to a download.
    @preconcurrency
    public func downloadsTranslation(
        _ pair: TranslationSession.Configuration?, then done: @escaping @MainActor @Sendable () async -> Void
    ) -> some View {
        translationTask(pair) { @concurrent session in
            do {
                try await session.prepareTranslation()
            } catch {
                // Downloaded or not, `done` still runs so the caller can clear the configuration.
            }
            await done()
        }
    }
}

/// A draft's delivery line: small, on his side, under his last bubble.
private struct DeliveryLineStyle: ViewModifier {
    func body(content: Content) -> some View {
        content.font(.meta).labelStyle(.titleAndIcon).frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.top, Metrics.Spacing.optical).transition(.opacity)
    }
}
