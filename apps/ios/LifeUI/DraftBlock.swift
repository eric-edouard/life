import LifeWire
import SwiftUI
import Translation
import UIKit

/// The exact message he approves, as a strip of the chat it goes into (decision 82, `gen_drafts.py`): the chat's head,
/// its last messages in the platform's bubble shapes in Life's greys, then the draft, dashed on a wash of the platform's
/// colour until it goes, and under it where its send stands (`DraftDelivery`). Mail is a small mail sheet instead. Kit decides what
/// each line is (`chatLines`, `textRuns`, `DraftDelivery`); a reply, a reaction, mentions or a file show only when the
/// draft carries them, never by network. The look alone is the network's (`ChatLook`).
public struct DraftBlock: View {
    public let decision: RequestForOwner
    public let draft: RequestForOwner.Draft
    /// Where the send stands: the outline goes once the app has it, and the line under the draft says each step. A
    /// draft still waiting for his answer says nothing under it.
    public var delivery = DraftDelivery.notSent
    /// On paper of its own (the notification); in an ask it sits on the thing's `tile` with no box.
    public var isBoxed = true
    /// The chat's own scroll, for a notification that cannot scroll; none on a page, which scrolls once, whole.
    public var maxChatHeight: CGFloat?
    /// Opens the draft's chat page ("See full chat", the head): only the app hands it; the notification can push none.
    public var openChat: (() -> Void)?

    @Environment(\.calendar) private var calendar
    @Environment(\.draftFileOpening) private var opening
    @State private var zoomScope = UUID()

    public init?(
        decision: RequestForOwner, delivery: DraftDelivery = .notSent, isBoxed: Bool = true,
        maxChatHeight: CGFloat? = nil, openChat: (() -> Void)? = nil
    ) {
        guard let draft = decision.draft else { return nil }
        (self.maxChatHeight, self.openChat) = (maxChatHeight, openChat)
        (self.decision, self.draft, self.delivery, self.isBoxed) = (
            decision, draft, delivery, isBoxed
        )
    }

    private var look: ChatLook { ChatLook.of(draft.channel) }
    private func isDrafted(bubble i: Int) -> Bool { delivery.isDrafted(bubble: i) }
    private var isDrafted: Bool { isDrafted(bubble: 0) }
    /// The translations of its bubbles that have one, in order.
    private var translations: [String] {
        draft.bubbleTranslations.compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }.filter {
            !$0.isEmpty
        }
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            ChatHead(decision: decision, draft: draft, look: look, openChat: openChat).padding(
                .bottom, Metrics.Spacing.s)
            if decision.replaces != nil {
                // ponytail: the plain muted line until the final design pass draws it.
                Text(PhoneCopy.replacesOlderDraft).font(.line).foregroundStyle(Palette.muted)
            }
            if decision.changed?.contains(.editHand) == true {
                // His hand edit: the words below are his, sent exactly so.
                Text(PhoneCopy.yourOwnWords).font(.line).foregroundStyle(Palette.muted)
            }
            if draft.isMail {
                mail
            } else if let maxChatHeight {
                ViewThatFits(in: .vertical) {
                    chat
                    ScrollView { chat }.defaultScrollAnchor(.bottom)
                }
                .frame(maxHeight: maxChatHeight)
                .fixedSize(horizontal: false, vertical: true)
            } else {
                chat
            }
            deliveryLine
            if !translations.isEmpty {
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
        }
        .padding(isBoxed ? Metrics.Spacing.l : Metrics.Spacing.zero)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card(isBoxed ? Palette.paper : .clear)
        .motion(Motion.rise, value: delivery)
        .accessibilityElement(children: .contain)
    }

    // MARK: A chat

    private var chat: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            if let openChat, !draft.isMail {
                // The whole chat, above the last messages the card stamped (P5).
                Button(PhoneCopy.seeFullChat, action: openChat)
                    .font(.line).foregroundStyle(look.accent).frame(maxWidth: .infinity)
                    .frame(minHeight: Metrics.tapTarget)
            }
            chatLines
        }
    }

    @ViewBuilder private var chatLines: some View {
        let lines = draft.chatLines(calendar: calendar)
        ForEach(lines.indices, id: \.self) { i in line(lines[i]) }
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
        } else {
            // As each path sends it: where a caption goes apart (iMessage), each file then the words; else the words
            // on the first file, then each next file alone.
            let files = draft.files ?? []
            if look.isCaptionApart, !files.isEmpty, !draft.bubbleWords.isEmpty {
                fileBubbles(files[...])
                copyable(drafted(words.textSelection(.enabled)), draft.bubbleWords.first)
            } else {
                copyable(drafted(draftContent), draft.bubbleWords.first)
                fileBubbles(files.dropFirst())
            }
            // Each next bubble whole, in order, as it goes.
            ForEach(Array(draft.bubbleWords.enumerated().dropFirst()), id: \.offset) { i, bubble in
                copyable(drafted(Text(bubble).textSelection(.enabled), bubble: i), bubble)
            }
        }
    }

    private var network: String { decision.head?.network ?? NetworkName.name(draft.channel) }

    /// Where the send stands, under his last bubble (or the mail) where the app draws its ticks: nothing while it waits
    /// for him.
    @ViewBuilder private var deliveryLine: some View {
        switch delivery {
        case .notSent: EmptyView()
        case .handed:
            Label {
                Text(GlanceCopy.confirming)
            } icon: {
                Glyph(.clock, size: 12)
            }.foregroundStyle(Palette.muted)
                .modifier(DeliveryLineStyle())
        case .sent:
            Label {
                Text(GlanceCopy.sent)
            } icon: {
                Glyph(.tick, size: 12)
            }.foregroundStyle(Palette.ok)
                .modifier(DeliveryLineStyle())
        case .partlySent(let sent, let of):
            // The rest surely did not go: his Try again sends it.
            Label {
                Text("\(sent) of \(of) sent · The rest not sent")
            } icon: {
                Glyph(.alert, size: 12)
            }.foregroundStyle(Palette.flag)
                .modifier(DeliveryLineStyle())
        case .mayHaveGone:
            // Never sent again from here: he checks the chat itself.
            VStack(alignment: .trailing, spacing: Metrics.Spacing.s) {
                Label {
                    Text(GlanceCopy.mayHaveGone)
                } icon: {
                    Glyph(.alert, size: 12)
                }
                .foregroundStyle(Palette.flag)
                if let url = decision.networkIdentity?.openUrl {
                    OpenInAppLink("Check in \(NetworkName.app(network))", url: url)
                }
            }
            .modifier(DeliveryLineStyle())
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
                // Its words, its time at their last line's foot (the prototype's `.tm`).
                HStack(alignment: .lastTextBaseline, spacing: Metrics.Spacing.s) {
                    if let text = line.text { Text(text) }
                    Text(line.at.clock(in: calendar.atZone(line.timeZone).timeZone)).font(.meta).foregroundStyle(
                        Palette.muted)
                }
                if let text = line.text, !line.isMine { MessageTranslation(text: text) }
            }
            .font(.line)
        }
        .messageSide(isMine: line.isMine)
    }

    /// One bubble of his per file, in order.
    @ViewBuilder private func fileBubbles(_ files: ArraySlice<RequestForOwner.Draft.File>) -> some View {
        ForEach(Array(zip(files.indices, files)), id: \.0) { index, file in
            opens(index, file) { drafted(fileRow(file.name, size: file.size, glyph: file.glyph)) }
                .messageSide(isMine: true)
        }
    }

    @ViewBuilder private func receivedFile(_ file: RequestForOwner.Draft.Recent.File) -> some View {
        if let token = file.token, let opening, let open = opening.openChat {
            let id = "\(zoomScope)/\(token)"
            Button {
                open(token, file.name, id)
            } label: {
                fileRow(file.name, size: file.size, glyph: file.kind.glyph)
            }.buttonStyle(.plain).matchedTransitionSource(id: id, in: opening.namespace)
        } else {
            fileRow(file.name, size: file.size, glyph: file.kind.glyph)
        }
    }

    /// A file of the draft: where the app draws it, a tap opens it full page, growing from it.
    @ViewBuilder private func opens(
        _ index: Int, _ file: RequestForOwner.Draft.File, @ViewBuilder _ content: () -> some View
    ) -> some View {
        if let opening {
            let id = "\(zoomScope)/file\(index)"
            Button {
                opening.open(decision.id, index, file.name, id)
            } label: {
                content()
            }
            .buttonStyle(.plain).accessibilityHint("Opens it")
            .matchedTransitionSource(id: id, in: opening.namespace)
        } else {
            content()
        }
    }

    /// The draft's own bubble: its subject (a new issue's title), the message it replies to, its first file, its words.
    private var draftContent: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if let subject = draft.subject { Text(subject).font(.bodyBold) }
            if let quoted = draft.quoted { quote(quoted, onSent: !isDrafted) }
            if let file = draft.files?.first {
                opens(0, file) { fileRow(file.name, size: file.size, glyph: file.glyph) }
            }
            if !draft.bubbleWords.isEmpty { words.textSelection(.enabled) }
        }
    }

    /// The message a reply or a reaction is on, as Life stamped it: its sender as the network named them, its file, and
    /// its whole text, in the platform's quote (WhatsApp's with its bar).
    private func quote(_ quoted: RequestForOwner.Draft.Quoted, onSent: Bool = false) -> some View {
        let accent = onSent ? look.bar : look.accent
        return VStack(alignment: .leading, spacing: Metrics.Spacing.hairlineGap) {
            Text(quoted.sender).font(.heading).foregroundStyle(accent)
            if let file = quoted.file { receivedFile(file).font(.line) }
            if !quoted.text.isEmpty {
                Text(quoted.text).font(.line).fixedSize(horizontal: false, vertical: true).opacity(
                    Metrics.Opacity.dim + Metrics.Opacity.faded)
            }
        }
        .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.s).frame(
            maxWidth: .infinity, alignment: .leading
        )
        .background(look.quoteTint, in: .rect(cornerRadius: Metrics.Radius.control))
        .overlay(alignment: .leading) { if look.hasQuoteBar { accent.frame(width: Metrics.Stroke.quoteBar) } }
        .clipShape(.rect(cornerRadius: Metrics.Radius.control))
    }

    /// His first bubble's words, each mention the draft names drawn the platform's way; held, they select.
    private var words: Text {
        draft.textRuns.reduce(Text(verbatim: "")) { all, run in
            let piece = run.isMention ? Text(run.text).bold().foregroundStyle(look.mention) : Text(run.text)
            return Text("\(all)\(piece)")
        }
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

    /// A drafted bubble (`bubble`, from 0): an outline in the platform's colour, dashed, over a wash of it, until it is
    /// handed; then solid.
    private func drafted(_ content: some View, bubble i: Int = 0) -> some View {
        let isDrafted = isDrafted(bubble: i)
        return MessageBubble(tone: isDrafted ? .washed : .sent, look: look, isDashed: isDrafted) { content.font(.line) }
            .animation(Motion.undrafted, value: isDrafted)
    }

    // MARK: Mail

    @ViewBuilder private var mail: some View {
        let sheet = decision.mailSheet
        if let thread = sheet?.thread {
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
        }
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(sheet?.fields ?? [], id: \.label) { field in
                HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.m) {
                    Text(field.label).foregroundStyle(Palette.muted).frame(
                        width: Metrics.Chat.rowFace, alignment: .leading)
                    Text(field.value).fontWeight(field.isBold ? .semibold : nil)
                }
                .font(.line)
            }
            if !draft.bubbleWords.isEmpty {
                copyable(
                    words.font(.body15).padding(.top, Metrics.Spacing.optical).textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading),
                    draft.bubbleWords.first, beside: .trailing)
            }
            ForEach(Array((draft.files ?? []).enumerated()), id: \.offset) { index, file in
                opens(index, file) {
                    Label("\(file.name) · \(file.size.formatted(.byteCount(style: .file)))", systemImage: file.glyph)
                        .font(.line)
                        .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
                        .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.control))
                }
            }
        }
        .foregroundStyle(Palette.fg).padding(Metrics.Spacing.m).frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.glass, in: .rect(cornerRadius: Metrics.Radius.control))
        .overlay {
            if isDrafted {
                // The same dashes as a chat's draft: Life's own look takes `fg`, softened.
                RoundedRectangle(cornerRadius: Metrics.Radius.control).strokeBorder(
                    look.accent.opacity(Metrics.Opacity.faded), style: ChatLook.dashed)
            }
        }
    }

    // MARK: Parts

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
}

/// What a tap on a draft's file does where the app draws it (the notification's draft opens none): opens the
/// `index`th file of card `card` full page, growing from the view `zoomFrom` names in `namespace`.
public struct DraftFileOpening {
    public let open: (_ card: String, _ index: Int, _ name: String, _ zoomFrom: String) -> Void
    public let namespace: Namespace.ID
    public let openChat: ((_ token: String, _ name: String, _ zoomFrom: String) -> Void)?

    public init(
        open: @escaping (_ card: String, _ index: Int, _ name: String, _ zoomFrom: String) -> Void,
        namespace: Namespace.ID,
        openChat: ((_ token: String, _ name: String, _ zoomFrom: String) -> Void)? = nil
    ) { (self.open, self.namespace, self.openChat) = (open, namespace, openChat) }
}

extension EnvironmentValues {
    @Entry public var draftFileOpening: DraftFileOpening?
}

/// A draft card's head: the network's mark, the chat's name (Life's guess of who with a "~", no more), and, when the
/// chat has a link of its network's, the arrow that opens it there.
private struct ChatHead: View {
    let decision: RequestForOwner
    let draft: RequestForOwner.Draft
    let look: ChatLook
    /// Opens its chat page (P5): the head's tap, and its menu beside Open in <app>; none where nothing can push a page.
    let openChat: (() -> Void)?

    @Environment(\.openURL) private var openURL
    /// The system took no app for the chat's link: said under the head.
    @State private var isUnopened = false

    var body: some View {
        let url = decision.networkIdentity?.openUrl
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            head(url)
            if isUnopened { Text(GlanceCopy.couldnTOpenTheChat).font(.line).foregroundStyle(Palette.flag) }
        }
        .motion(Motion.standard, value: isUnopened)
    }

    private func head(_ url: URL?) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            if let openChat {
                Button(action: openChat) { who }.buttonStyle(.plain).accessibilityHint("Opens the chat")
            } else {
                who
            }
            Spacer(minLength: 0)
            if let openChat {
                // The whole chat in Life, or the network's own app, one tap away (P5).
                Menu {
                    Button(action: openChat) {
                        Label {
                            Text(PhoneCopy.seeFullChat)
                        } icon: {
                            Glyph.image(.bubble)
                        }
                    }
                    if let url {
                        Button {
                            open(url)
                        } label: {
                            Label {
                                Text(UICopy.openChat(NetworkName.app(network)))
                            } icon: {
                                Glyph.image(.open)
                            }
                        }
                    }
                } label: {
                    arrow
                }
                .accessibilityLabel("Chat")
            } else if let url {
                Button {
                    open(url)
                } label: {
                    arrow
                }
                .buttonStyle(.plain).accessibilityLabel(UICopy.openChat(NetworkName.app(network)))
            }
        }
    }

    /// The face and who it goes to, on which network.
    private var who: some View {
        HStack(spacing: Metrics.Spacing.m) {
            if !decision.isRecipientGuessed, let party = decision.networkIdentity?.party {
                Face(party: party, size: Metrics.disc)
            } else {
                Face(name: name, size: Metrics.disc)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(name).font(.rowTitle).foregroundStyle(Palette.fg)
                // The network's name ("iMessage"), never the app's ("Messages"); mail with its mark, its subject in the
                // sheet's own row.
                HStack(spacing: Metrics.Spacing.xs) {
                    if draft.isMail { Glyph(.mail, size: Metrics.Chat.badge) }
                    Text(network)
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

    private var network: String { decision.head?.network ?? NetworkName.name(draft.channel) }

    /// Who it goes to, mail as any chat: a face is a person's.
    private var name: String {
        decision.isRecipientGuessed
            ? "~ " + (decision.networkIdentity?.shownName ?? draft.to) : decision.head?.name ?? draft.to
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
    fileprivate var glyph: String { isPhoto ? "photo" : "doc" }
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
            try? await session.prepareTranslation()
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
