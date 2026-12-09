import LifeConnector
import NaturalLanguage
import SwiftUI
import Translation
import UIKit

/// The exact message he approves, as a strip of the chat it goes into (decision 82, `gen_drafts.py`): the chat's head,
/// its last messages in the platform's bubble shapes in Life's greys, then the draft in the platform's full sent colour
/// on a shadow, with "Not sent" where the ticks will be. Mail is a small mail sheet instead. Kit decides what
/// each line is (`chatLines`, `textRuns`, `DraftDelivery`); a reply, a reaction, mentions or a file show only when the
/// draft carries them, never by network. The look alone is the network's (`ChatLook`).
public struct DraftBlock: View {
    public let decision: Decision
    public let draft: Decision.Draft
    /// Where the send stands: the ticks spring in and the shadow fades as its steps pass.
    public var delivery = DraftDelivery.notSent
    /// A send he tried that went nowhere: only then does the chat say "Not sent". A draft still waiting for his answer
    /// says nothing under it.
    /// On paper of its own (the notification); in an ask it sits on the thing's `tile` with no box.
    public var isBoxed = true
    /// The chat's own scroll, for a notification that cannot scroll; none on a page, which scrolls once, whole.
    public var maxChatHeight: CGFloat?

    @Environment(\.calendar) private var calendar
    @Environment(\.draftFileOpening) private var opening
    @State private var zoomScope = UUID()

    public init?(
        decision: Decision, delivery: DraftDelivery = .notSent, isBoxed: Bool = true,
        maxChatHeight: CGFloat? = nil
    ) {
        guard let draft = decision.draft else { return nil }
        self.maxChatHeight = maxChatHeight
        (self.decision, self.draft, self.delivery, self.isBoxed) = (
            decision, draft, delivery, isBoxed
        )
    }

    private var look: ChatLook { ChatLook.of(draft.channel) }
    /// Life's steps say it went: the shadow fades. One that may have gone stays drafted.
    private var isSent: Bool { delivery == .handed || delivery == .sent }

    public var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            ChatHead(decision: decision, draft: draft, look: look).padding(.bottom, Metrics.Spacing.s)
            if decision.replaces != nil {
                // ponytail: the plain muted line until the final design pass draws it.
                Text("Replaces an older draft").font(.line).foregroundStyle(Palette.muted)
            }
            if decision.changed?.contains(.editHand) == true {
                // His hand edit: the words below are his, sent exactly so.
                Text("Your own words").font(.line).foregroundStyle(Palette.muted)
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
            if let translation = draft.translation?.trimmingCharacters(in: .whitespacesAndNewlines),
                !translation.isEmpty
            {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text("Translation")
                        .font(.metaStrong)
                        .foregroundStyle(Palette.muted)
                    Text(translation)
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
        .padding(isBoxed ? Metrics.Spacing.l : 0)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(isBoxed ? Palette.paper : .clear, in: .rect(cornerRadius: Metrics.Radius.block))
        .motion(Motion.rise, value: delivery)
        .accessibilityElement(children: .contain)
    }

    // MARK: A chat

    private var chat: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) { chatLines }
    }

    @ViewBuilder private var chatLines: some View {
        let lines = draft.chatLines(calendar: calendar)
        ForEach(lines.indices, id: \.self) { i in line(lines[i]) }
        if let reaction = draft.reaction, let quoted = draft.quoted {
            // Nothing proves which of the last messages it is: the message reacted to shows apart, as Life stamped
            // it, the emoji on its corner.
            quote(quoted).padding(.top, Metrics.Spacing.s)
                .overlay(alignment: .bottomTrailing) {
                    Text(reaction).font(.line).padding(.horizontal, 7).padding(.vertical, 1)
                        .background(look.sent, in: .capsule)
                        .offset(x: -Metrics.Spacing.s, y: Metrics.Spacing.m)
                }
                .padding(.bottom, Metrics.Spacing.m)
        } else {
            // As each path sends it: where a caption goes apart (iMessage), each file then the words; else the words
            // on the first file, then each next file alone.
            let files = draft.files ?? []
            if look.isCaptionApart, !files.isEmpty, draft.text != nil {
                fileBubbles(files[...])
                side(isMine: true) { drafted(words.textSelection(.enabled)) }
            } else {
                side(isMine: true) { drafted(draftContent) }
                fileBubbles(files.dropFirst())
            }
        }
    }

    @ViewBuilder private func line(_ line: Decision.Draft.ChatLine) -> some View {
        if let day = line.newDay {
            Text(SaidWords.day(day, timeZone: calendar.atZone(line.timeZone).timeZone))
                .font(.line).foregroundStyle(Palette.muted).frame(maxWidth: .infinity)
                .padding(.vertical, Metrics.Spacing.xs)
        }
        if let sender = line.sender {
            Text(sender.name).font(.heading).foregroundStyle(ChatLook.senders[sender.tone % ChatLook.senders.count])
                .padding(.leading, Metrics.Spacing.xs).padding(.top, Metrics.Spacing.xs)
        }
        side(isMine: line.isMine) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                if let file = line.file {
                    fileRow(file.name, size: file.size, glyph: file.kind.glyph)
                }
                // Its words, its time at their last line's foot (the prototype's `.tm`).
                HStack(alignment: .lastTextBaseline, spacing: Metrics.Spacing.s) {
                    if let text = line.text { Text(text) }
                    Text(line.at.clock(in: calendar.atZone(line.timeZone).timeZone)).font(.meta).foregroundStyle(
                        Palette.muted)
                }
                if let text = line.text, !line.isMine { LineTranslation(text: text) }
            }
            .font(.line).foregroundStyle(Palette.fg)
            .padding(.horizontal, 11).padding(.vertical, 7)
            .background(
                line.isMine ? look.bar.opacity(Metrics.Opacity.wash) : Palette.tint, in: bubble(isMine: line.isMine))
        }
    }

    /// One bubble of his per file, in order.
    @ViewBuilder private func fileBubbles(_ files: ArraySlice<Decision.Draft.File>) -> some View {
        ForEach(Array(zip(files.indices, files)), id: \.0) { index, file in
            side(isMine: true) {
                opens(index, file) { drafted(fileRow(file.name, size: file.size, glyph: file.glyph)) }
            }
        }
    }

    /// A file of the draft: where the app draws it, a tap opens it full page, growing from it.
    @ViewBuilder private func opens(
        _ index: Int, _ file: Decision.Draft.File, @ViewBuilder _ content: () -> some View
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
        VStack(alignment: .leading, spacing: 5) {
            if let subject = draft.subject { Text(subject).font(.bodyBold) }
            if let quoted = draft.quoted { quote(quoted) }
            if let file = draft.files?.first {
                opens(0, file) { fileRow(file.name, size: file.size, glyph: file.glyph) }
            }
            if draft.text != nil { words.textSelection(.enabled) }
        }
    }

    /// The message a reply or a reaction is on, as Life stamped it: its sender as the network named them, its file, and
    /// its whole text, in the platform's quote (WhatsApp's with its bar).
    private func quote(_ quoted: Decision.Draft.Quoted) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(quoted.sender).font(.heading).foregroundStyle(look.bar)
            if let file = quoted.file { fileRow(file.name, size: file.size, glyph: file.kind.glyph).font(.line) }
            if !quoted.text.isEmpty {
                Text(quoted.text).font(.line).fixedSize(horizontal: false, vertical: true).opacity(0.9)
            }
        }
        .padding(.horizontal, 9).padding(.vertical, 5).frame(maxWidth: .infinity, alignment: .leading)
        .background(look.quoteTint, in: .rect(cornerRadius: Metrics.Radius.control))
        .overlay(alignment: .leading) { if look.hasQuoteBar { look.bar.frame(width: 3) } }
        .clipShape(.rect(cornerRadius: Metrics.Radius.control))
    }

    /// His words, each mention the draft names drawn the platform's way; held, they copy (a draft Life can't send is his
    /// to copy and send himself).
    private var words: Text {
        draft.textRuns.reduce(Text(verbatim: "")) { all, run in
            let piece = run.isMention ? Text(run.text).bold().foregroundStyle(look.mention) : Text(run.text)
            return Text("\(all)\(piece)")
        }
    }

    /// A drafted bubble: an outline in the platform's accent, dashed, over a wash of it, until it is sent; then solid.
    @ViewBuilder private func drafted(_ content: some View) -> some View {
        let shape = bubble(isMine: true)
        content.font(.line).foregroundStyle(look.text)
            .padding(.horizontal, 11).padding(.vertical, 7)
            .background(isSent ? look.sent : AnyShapeStyle(look.bar.opacity(Metrics.Opacity.wash)), in: shape)
            .overlay { if !isSent { shape.strokeBorder(look.bar, style: Self.dashed) } }
            .animation(Motion.undrafted, value: isSent)
    }

    private static let dashed = StrokeStyle(lineWidth: 1.5, dash: [5, 3])

    private func bubble(isMine: Bool) -> UnevenRoundedRectangle {
        let (r, t) = (look.radius, look.tail)
        return UnevenRoundedRectangle(
            topLeadingRadius: r, bottomLeadingRadius: isMine ? r : t, bottomTrailingRadius: isMine ? t : r,
            topTrailingRadius: r)
    }

    /// One message on its side, wrapping at about 80% of the strip's width (the prototype's `.cm`): 72% of the
    /// thread's, the container SwiftUI measures from.
    private func side(isMine: Bool, @ViewBuilder _ content: () -> some View) -> some View {
        content().fixedSize(horizontal: false, vertical: true)
            .containerRelativeFrame(.horizontal, alignment: isMine ? .trailing : .leading) { width, _ in width * 0.72 }
            .frame(maxWidth: .infinity, alignment: isMine ? .trailing : .leading)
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
        VStack(alignment: .leading, spacing: 6) {
            ForEach(sheet?.fields ?? [], id: \.label) { field in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(field.label).foregroundStyle(Palette.muted).frame(width: 52, alignment: .leading)
                    Text(field.value).fontWeight(field.isBold ? .semibold : nil)
                }
                .font(.line)
            }
            if draft.text != nil { words.font(.body15).padding(.top, 2).textSelection(.enabled) }
            ForEach(Array((draft.files ?? []).enumerated()), id: \.offset) { index, file in
                opens(index, file) {
                    Label("\(file.name) · \(file.size.formatted(.byteCount(style: .file)))", systemImage: file.glyph)
                        .font(.line)
                        .padding(.horizontal, 10).padding(.vertical, 6)
                        .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.control))
                }
            }
        }
        .foregroundStyle(Palette.fg).padding(Metrics.Spacing.m).frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.glass, in: .rect(cornerRadius: Metrics.Radius.control))
        .overlay {
            if !isSent {
                RoundedRectangle(cornerRadius: Metrics.Radius.control).strokeBorder(Palette.line, style: Self.dashed)
            }
        }
    }

    // MARK: Parts

    private func fileRow(_ name: String, size: Int?, glyph: String) -> some View {
        HStack(spacing: 10) {
            Image(systemName: glyph).frame(width: 36, height: 36)
                .background(look.quoteTint, in: .rect(cornerRadius: Metrics.Radius.control))
            VStack(alignment: .leading, spacing: 0) {
                Text(name).fontWeight(.semibold)
                if let size { Text(size.formatted(.byteCount(style: .file))).font(.line).opacity(0.75) }
            }
        }
    }
}

/// What a tap on a draft's file does where the app draws it (the notification's draft opens none): opens the
/// `index`th file of card `card` full page, growing from the view `zoomFrom` names in `namespace`.
public struct DraftFileOpening {
    public let open: (_ card: String, _ index: Int, _ name: String, _ zoomFrom: String) -> Void
    public let namespace: Namespace.ID

    public init(
        open: @escaping (_ card: String, _ index: Int, _ name: String, _ zoomFrom: String) -> Void,
        namespace: Namespace.ID
    ) { (self.open, self.namespace) = (open, namespace) }
}

extension EnvironmentValues {
    @Entry public var draftFileOpening: DraftFileOpening?
}

/// A draft card's head: the network's mark, the chat's name (Life's guess of who with a "~", no more), and, when the
/// chat has a link of its network's, the arrow that opens it there.
private struct ChatHead: View {
    let decision: Decision
    let draft: Decision.Draft
    let look: ChatLook

    @Environment(\.openURL) private var openURL
    /// The system took no app for the chat's link: said under the head.
    @State private var isUnopened = false

    var body: some View {
        let url = decision.networkIdentity?.openUrl
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            head(url)
            if isUnopened { Text("Couldn't open the chat.").font(.line).foregroundStyle(Palette.flag) }
        }
        .motion(Motion.standard, value: isUnopened)
    }

    private func head(_ url: URL?) -> some View {
        HStack(spacing: Metrics.Spacing.m) {
            if !decision.isRecipientGuessed, let party = decision.networkIdentity?.party {
                Face(party: party, size: Metrics.disc)
            } else {
                let initials = SaidWords.initials(name)
                Group {
                    if initials.isEmpty { LifeIcon("person") } else { Text(initials) }
                }
                .font(.rowTitle).frame(width: Metrics.disc, height: Metrics.disc).background(Palette.tint, in: .circle)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                Text(name).font(.rowTitle).foregroundStyle(Palette.fg)
                Text(Channel.app(network)).font(.line).foregroundStyle(Palette.muted)
            }
            Spacer(minLength: 0)
            if let url {
                Button {
                    isUnopened = false
                    openURL(url) { isUnopened = !$0 }
                } label: {
                    Glyph(.open, size: 18).foregroundStyle(look.bar)
                        .frame(width: Metrics.tapTarget, height: Metrics.tapTarget)
                        .background(look.bar.opacity(Metrics.Opacity.wash), in: .circle)
                }
                .buttonStyle(.plain).accessibilityLabel(UICopy.openChat(Channel.app(network)))
            }
        }
    }

    private var network: String { decision.head?.network ?? Channel.name(draft.channel) }

    private var name: String {
        if draft.isMail {
            return [network, draft.quoted?.subject ?? draft.subject].compactMap(\.self).joined(separator: " · ")
        }
        return decision.isRecipientGuessed
            ? "~ " + (decision.networkIdentity?.shownName ?? draft.to) : decision.head?.name ?? draft.to
    }
}

/// A platform's look in a draft's chat, keyed by the draft's channel: a style token table (decision 82), never what a
/// chat can do. Its colours are the platforms' own, dark then light, the one colour-literal exception besides the
/// pendant's drawing (`apps/ios/AGENTS.md`); a network it doesn't know takes Life's filled look.
struct ChatLook {
    var sent: AnyShapeStyle
    var text: Color
    var quoteTint: Color
    /// The quoted sender's colour, and the bar at the quote's left where the platform draws one.
    var bar: Color
    var hasQuoteBar = false
    var mention: Color
    var radius: CGFloat
    /// The corner on his side's foot, a tail.
    var tail: CGFloat
    /// A file then its words as a second bubble, as it will really arrive (Messages.app).
    var isCaptionApart = false

    /// A group's sender colours, in the order they first wrote.
    static let senders = [
        Palette.token(dark: 0xffb162, light: 0xb5640a), Palette.token(dark: 0x7bc8f6, light: 0x0f6fa8),
        Palette.token(dark: 0xe28fd1, light: 0xa23c8f),
    ]

    static func of(_ channel: String?) -> ChatLook {
        switch channel {
        case "whatsapp":
            solid(
                Palette.token(dark: 0x005c4b, light: 0xd9fdd3), text: Palette.token(dark: 0xe9edef, light: 0x111b21),
                shade: (0.22, 0.07), bar: Palette.token(dark: 0x06cf9c, light: 0x1fa855),
                mention: Palette.token(dark: 0x53bdeb, light: 0x027eb5), radius: 12, tail: 3, hasQuoteBar: true)
        case "imessage":
            solid(
                Palette.token(dark: 0x0b84ff, light: 0x0b84ff), shade: (0.18, 0.14),
                bar: Palette.token(dark: 0x64b0ff, light: 0x0b84ff), radius: 18, tail: 6, isCaptionApart: true)
        case "line":
            solid(
                Palette.token(dark: 0x06c755, light: 0x06c755), shade: (0.16, 0.12),
                bar: Palette.token(dark: 0xe6ffef, light: 0xe6ffef), radius: 16, tail: 4)
        case "telegram":
            solid(
                Palette.token(dark: 0x2b5278, light: 0xeffdde), text: Palette.token(dark: 0xffffff, light: 0x000000),
                shade: (0.2, 0.06), bar: Palette.token(dark: 0x6ab3f3, light: 0x3a8e26),
                mention: Palette.token(dark: 0x8ecbff, light: 0x168acd), radius: 14, tail: 4)
        case "messenger":
            solid(
                Palette.token(dark: 0x0866ff, light: 0x0866ff), shade: (0.18, 0.14),
                bar: Palette.token(dark: 0xdbe8ff, light: 0xe6efff), radius: 18, tail: 5)
        case "instagram":
            ChatLook(
                sent: AnyShapeStyle(
                    LinearGradient(
                        colors: [
                            Palette.token(dark: 0x7a3cf7, light: 0x7a3cf7),
                            Palette.token(dark: 0x2f6bff, light: 0x2f6bff),
                        ],
                        startPoint: .topLeading, endPoint: .bottomTrailing)),
                text: .white, quoteTint: shade(0.18, 0.14), bar: Palette.token(dark: 0xe8dcff, light: 0xefe6ff),
                mention: .white, radius: 20, tail: 6)
        default:
            solid(
                Palette.fg, text: Palette.on, shade: (0.22, 0.08), bar: Palette.on, mention: Palette.on, radius: 16,
                tail: 4)
        }
    }

    private static func solid(
        _ sent: Color, text: Color = .white, shade tint: (dark: Double, light: Double), bar: Color,
        mention: Color = .white, radius: CGFloat, tail: CGFloat, hasQuoteBar: Bool = false,
        isCaptionApart: Bool = false
    ) -> ChatLook {
        ChatLook(
            sent: AnyShapeStyle(sent), text: text, quoteTint: shade(tint.dark, tint.light), bar: bar,
            hasQuoteBar: hasQuoteBar, mention: mention, radius: radius, tail: tail,
            isCaptionApart: isCaptionApart)
    }

    /// Black at a strength for dark and one for light: a quote's inset on the bubble.
    /// Nonisolated, as `Palette`'s: SwiftUI resolves the colour on its render thread.
    private nonisolated static func shade(_ dark: Double, _ light: Double) -> Color {
        Color(uiColor: UIColor { UIColor(white: 0, alpha: $0.userInterfaceStyle == .light ? light : dark) })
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

extension Decision.Draft.File {
    fileprivate var glyph: String { isPhoto ? "photo" : "doc" }
}

/// A message in a language his phone isn't set to, translated to English (Life's memory language) under its words,
/// muted, inside its bubble (a draft's chat strip, a guessed person's message). On the phone, by Apple's on-device
/// Translation: the words never leave it. Nothing shows while the language is unsure, the same as his, or not
/// downloaded for Translation on his phone.
public struct LineTranslation: View {
    public let text: String
    public init(text: String) { self.text = text }
    @State private var english: String?

    public var body: some View {
        Group {
            if let english {
                Text(english).font(.line).foregroundStyle(Palette.muted).textSelection(.enabled)
            }
        }
        .task(id: text) { english = await Self.translated(text) }
    }

    /// Its English, from a language his phone already holds for Translation; none when it holds none.
    private static func translated(_ text: String) async -> String? {
        guard let source = foreignLanguage(of: text) else { return nil }
        let session = TranslationSession(installedSource: source, target: english)
        return try? await session.translate(text).targetText
    }

    private static let english = Locale.Language(identifier: "en")

    /// The text's language when sure of it (80 %) and it is none of his phone's languages nor English, else nil.
    private static func foreignLanguage(of text: String) -> Locale.Language? {
        let recognizer = NLLanguageRecognizer()
        recognizer.processString(text)
        guard let (language, confidence) = recognizer.languageHypotheses(withMaximum: 1).first, confidence >= 0.8
        else { return nil }
        let his = Set(Locale.preferredLanguages.map { Locale.Language(identifier: $0).languageCode }).union([
            english.languageCode
        ])
        let found = Locale.Language(identifier: language.rawValue)
        return his.contains(found.languageCode) ? nil : found
    }
}
