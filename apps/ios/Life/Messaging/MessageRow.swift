import LifeMessaging
import LifeWire
import LifeUI
import SwiftUI
import UIKit

private let kMessageHighlightMultiplier: Double = 1.5
/// The mark of the network a merged chat moved to.
private let kNetworkChangeMark: CGFloat = 12

@ViewBuilder internal func messageHighlight(_ radius: CGFloat, _ isOn: Bool) -> some View {
    if isOn {
        Rectangle()
            .fill(Palette.ai.opacity(Metrics.Opacity.wash * kMessageHighlightMultiplier))
            .clipShape(.rect(cornerRadius: radius))
            .allowsHitTesting(false)
            .transition(.opacity)
    }
}

@ViewBuilder internal func messageHighlight(_ shape: UnevenRoundedRectangle, _ isOn: Bool) -> some View {
    if isOn {
        shape
            .fill(Palette.ai.opacity(Metrics.Opacity.wash * kMessageHighlightMultiplier))
            .allowsHitTesting(false)
            .transition(.opacity)
    }
}

/// One message on a chat page: a group sender's face and name on a run's first, then its kind's view, its reactions on
/// its foot, his swipe to reply and his long press: the reaction bar over it, its menu's acts under it.
struct MessageRow: View {
    let page: ChatPageStore
    let item: ChatPage.Item
    let chat: ChatPageChat
    let isGroup: Bool
    var pageView: () -> UIView? = { nil }
    let jump: (MessageRef, ChatRef) -> Void
    /// Lifts this message into the page's `MessageFocus`; nil puts it back.
    let focus: (FocusedMessage?) -> Void
    /// Lifted now: drawn by the focus, so not here.
    var isFocused = false
    /// The chat's last word: his says how far it went under it.
    var isNewest = false
    /// Just jumped to via a reply quote or search hit: highlight clipped strictly to the bubble's shape.
    internal var isHighlighted: Bool = false
    @Environment(LifeReachability.self) private var reachability
    @Environment(Toasts.self) private var toasts
    @Environment(MessagingStore.self) private var messaging
    @Environment(ComposerStore<AskAttachment>.self) private var composers
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.pageID) private var pageID
    @Environment(\.isEveryAppInstalled) private var isEveryAppInstalled
    /// Where it is drawn in the page, for the focus to lift it in place.
    @State private var thumbnails: [String: UIImage] = [:]
    /// Its files' zoom ids' scope: a file's page grows out of its tile (`pageZoomSource`).
    @State private var zoomScope = UUID()
    @State private var failedThumbnails: Set<String> = []
    /// Read only when his long press lifts it: a plain reference, so a scroll moving it never redraws the row.
    @State private var drawnAt = DrawnAt()
    /// Whether his menu hid or showed its translation.
    @State private var translationVisibility = MessageTranslationVisibility.automatic
    /// "+" on the reaction bar: the emoji keyboard, for any emoji.
    @State private var isPickingEmoji = false

    /// His reaction on its way (`ChatPageStore.reacting`).
    private var reacting: ChatPageStore.ReactionChange? { page.reacting[message.id] }
    /// Why his last act on it didn't go (`ChatPageStore.actFailures`).
    private var actFailure: String? { page.actFailures[message.id] }
    /// His Unsend (`ChatPageStore.unsending`).
    private var unsending: Bool? { page.unsending[message.id] }

    private var message: ChatMessage { item.message }
    /// His edit of it on its way (`ChatSends.edits`): its new words drawn here, pending until it went.
    private var hisEdit: ChatSends.Edit? { messaging.sends(page.target).edits[message.id] }
    /// Its words as shown: his edit's while one stands in for them.
    private var shownText: String { hisEdit?.words ?? message.text }
    /// The bubble text after suppressing a raw URL already represented by this same message's `LinkCard`.
    private var displayText: String {
        ChatLinkDisplay.bubbleText(
            for: shownText,
            linkURL: message.link?.url,
            hasQuote: message.replyTo != nil,
            hasTranslation: translation != nil,
            hasPendingEdit: hisEdit != nil
        )
    }
    private var hasLinkCard: Bool { message.link?.url.flatMap(URL.init(string:)) != nil }
    /// "Today 21:04", and on his how far it went.
    private var when: String {
        let day = chatDayOf(message.at, now: reachability.now(), calendar: .autoupdatingCurrent)
        let sent = "\(day) \(chatTimeOf(message.at, calendar: .autoupdatingCurrent))"
        guard let delivery = page.delivery(of: message), delivery != .sent else { return sent }
        return MessageCaption.status(delivery).map { "\(sent) · \($0)" } ?? sent
    }
    /// Its words changed since they were sent: by their sender, or by his edit on its way.
    private var isEdited: Bool { item.look.body == .bubble && (item.look.isEdited || hisEdit != nil) }
    private var look: ChatLook { .of(message.chat.source) }
    private var isMine: Bool { message.fromMe }
    /// A group's others: the face's gutter on every bubble, the face on a run's first.
    private var hasGutter: Bool { isGroup && !isMine && !isLine }
    private var isLine: Bool { message.kind == .system }
    private var isCall: Bool { message.kind == .call }
    /// The first message through another network of a merged chat: its mark stands over it, and no bubble joins across.
    private var changesNetwork: Bool { chat.networks.count > 1 && page.isNetworkChange(at: item.index) }
    private var opensRun: Bool { item.place.opensRun || changesNetwork }
    private var closesRun: Bool {
        item.place.closesRun || (chat.networks.count > 1 && page.isNetworkChange(at: item.index + 1))
    }
    /// The bubble of its words comes after its files' own, and before its link's card.
    private var opensRunWithWords: Bool { opensRun && (captioned != nil || message.files.isEmpty) }
    /// The message's own chat in its app.
    private var open: ChatOpen? { chat.open(in: message.chat) }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            content
            if let annotations = message.annotations, !annotations.isEmpty {
                annotationRow(annotations)
                    .padding(.leading, hasGutter ? Metrics.Chat.headFace + Metrics.Spacing.s : Metrics.Spacing.zero)
            }
            MessageCaption(
                status: isNewest && isMine && !isLine && !isCall
                    ? page.delivery(of: message).flatMap(MessageCaption.status) : nil,
                openVersions: isEdited ? { door.open(.messageVersions(message.id), zoom: .system) } : nil,
                isMine: isMine
            )
            .padding(.leading, hasGutter ? Metrics.Chat.headFace + Metrics.Spacing.s : Metrics.Spacing.zero)
        }
        .padding(.top, opensRun ? Metrics.Spacing.row : (hasLinkCard ? Metrics.Spacing.xs : Metrics.Spacing.optical))
        .task(id: message.id) { await readThumbnails() }
    }

    private func annotationRow(_ annotations: [PluginAnnotation]) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: Metrics.Spacing.xs) {
                ForEach(Array(annotations.enumerated()), id: \.offset) { _, annotation in
                    let colors = Self.annotationColors(for: annotation.tone)
                    Button {
                        door.open(.pluginAnnotation(annotation), zoom: .system)
                    } label: {
                        HStack(spacing: Metrics.Spacing.xs) {
                            if let symbol = annotation.symbol, UIImage(systemName: symbol) != nil {
                                Image(systemName: symbol).font(.meta)
                            }
                            Text(annotation.label).font(.meta).lineLimit(1)
                        }
                        .foregroundStyle(colors.fg)
                        .padding(.horizontal, Metrics.Spacing.s)
                        .padding(.vertical, Metrics.Spacing.xs)
                        .background(colors.bg, in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(annotation.label)
                }
            }
            .frame(maxWidth: .infinity, alignment: isMine ? .trailing : .leading)
        }
        .padding(.top, Metrics.Spacing.xs)
    }

    private static func annotationColors(for tone: PluginAnnotation.Tone) -> (fg: Color, bg: Color) {
        switch tone {
        case .info: (Palette.ai, Palette.ai.opacity(Metrics.Opacity.wash))
        case .caution: (Palette.warn, Palette.warn.opacity(Metrics.Opacity.wash))
        case .warning: (Palette.flag, Palette.flag.opacity(Metrics.Opacity.wash))
        case .neutral, .unknown: (Palette.muted, Palette.wash)
        }
    }

    /// The message over its caption: its network's mark and sender where they stand, its face, its kind's view.
    private var content: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
            if changesNetwork {
                HStack { NetworkMark(network: message.chat.source, size: kNetworkChangeMark) }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(NetworkName.name(message.chat.source))
                    .padding(.horizontal, ChatLook.insetX)
                    .frame(maxWidth: .infinity, alignment: isLine ? .center : isMine ? .trailing : .leading)
            }
            if let tone = item.place.senderTone, let sender = message.sender, !isLine {
                SenderName(name: sender.name, tone: tone)
                    .padding(.leading, hasGutter ? Metrics.Chat.headFace + Metrics.Spacing.s : Metrics.Spacing.zero)
            }
            HStack(alignment: .top, spacing: Metrics.Spacing.s) {
                if hasGutter {
                    Group {
                        if item.place.opensRun, let sender = message.sender {
                            Face(
                                name: sender.name, kind: sender.partyKind, pictureID: sender.picture?.oneID,
                                size: Metrics.Chat.headFace)
                        } else {
                            Color.clear
                        }
                    }
                    .frame(width: Metrics.Chat.headFace, height: Metrics.Chat.headFace)
                }
                shown
            }
        }
    }

    // MARK: Kinds

    /// The message as drawn, its long press lifting it into the page's `MessageFocus`; hidden in place while lifted.
    private var shown: some View {
        drawn
            .background { UIViewRefAnchor { drawnAt.view = $0 } }
            .opacity(isFocused ? 0 : 1)
            .swipeToReply(canReply ? { reply() } : nil)
            .contentShape(.rect)
            // Over every tap inside it (a reply's quote, a voice note's play, a file, "Edited"): a long press anywhere
            // on the message lifts it; a short tap still reaches what it lands on.
            .highPriorityGesture(LongPressGesture(minimumDuration: 0.35).onEnded { _ in focus(focused) })
            .accessibilityAction(named: "Actions") { focus(focused) }
    }

    @ViewBuilder private var drawn: some View {
        if let unsending {
            DeletedLine(
                text: unsending ? "Unsending…" : "You unsent this message", isMine: true, isFirstOfRun: opensRun,
                isLastOfRun: closesRun, look: look, mark: nil, isHighlighted: isHighlighted)
        } else {
            drawn(as: item.look.body)
        }
    }

    @ViewBuilder private func drawn(as body: ChatMessage.LookBody) -> some View {
        switch body {
        case .deletedByOthers:
            DeletedLine(
                text: message.text.isEmpty ? ChatPage.word(of: message.files.first?.kind ?? .file) : message.text,
                isMine: isMine, isFirstOfRun: opensRun, isLastOfRun: closesRun, look: look,
                isHighlighted: isHighlighted)
        case .hidden:
            kind.hiddenInLife(isMine: isMine)
        case .bubble:
            kind
        }
    }

    @ViewBuilder private var kind: some View {
        if let call = message.call {
            CallCard(
                call: call, at: message.at, look: look, isMine: isMine, isFirstOfRun: opensRun,
                isLastOfRun: closesRun, isHighlighted: isHighlighted)
        } else if message.kind == .system {
            CallLine(text: message.text, isHighlighted: isHighlighted)
        } else if let unavailable = message.unavailable {
            MessageBubble(tone: isMine ? .sent : .theirs, look: look, isFirstOfRun: opensRun, isLastOfRun: closesRun) {
                CouldntShow(text: unavailable.line, open: open, mark: Self.mark(of: unavailable.kind))
            }
            .overlay {
                messageHighlight(
                    look.bubble(isMine: isMine, isFirstOfRun: opensRun, isLastOfRun: closesRun), isHighlighted)
            }
            .messageSide(isMine: isMine)
            .reactions(reactions, isOnMine: isMine)
        } else {
            VStack(
                alignment: isMine ? .trailing : .leading,
                spacing: hasLinkCard ? Metrics.Spacing.xs : Metrics.Spacing.optical
            ) {
                if let sticker = message.sticker {
                    StickerView(format: sticker.format, alt: sticker.alt ?? "🙂", token: sticker.token) {
                        form in try await page.readFile(token: sticker.token, form: form)
                    }
                    .overlay { messageHighlight(Metrics.Radius.control, isHighlighted) }
                    .frame(maxWidth: .infinity, alignment: isMine ? .trailing : .leading)
                } else if let captioned {
                    // Its words caption it: one bubble, as the network draws it.
                    TextBubble(
                        text: displayText, look: look, isMine: isMine, isFirstOfRun: opensRunWithWords,
                        isLastOfRun: closesRun, quote: quote,
                        isHighlighted: isHighlighted, translation: translation
                    ) {
                        file(captioned, isCaptioned: true)
                    }
                    .opacity(hisEdit?.isSent == false ? Metrics.Opacity.pending : 1)
                } else {
                    ForEach(message.files, id: \.token) { file($0) }
                }
                if !displayText.isEmpty, captioned == nil {
                    TextBubble(
                        text: displayText, look: look, isMine: isMine, isFirstOfRun: opensRunWithWords,
                        isLastOfRun: closesRun, quote: quote,
                        isHighlighted: isHighlighted, translation: translation,
                        media: { EmptyView() }
                    )
                    .opacity(hisEdit?.isSent == false ? Metrics.Opacity.pending : 1)
                }
                if let link = message.link, let url = link.url.flatMap(URL.init(string:)) {
                    LinkCard(
                        url: url, line: link.description, title: link.title,
                        picture: link.image.flatMap(thumbnail), hasPicture: link.image != nil
                    )
                    .overlay {
                        messageHighlight(
                            Metrics.Radius.control, isHighlighted && displayText.isEmpty && captioned == nil)
                    }
                    .messageSide(isMine: isMine)
                }
            }
            .reactions(reactions, isOnMine: isMine)
            .background { if isPickingEmoji { EmojiKeyboard(picked: react) { isPickingEmoji = false } } }
            .onChange(of: message.reactions) { page.reactionsRead(on: message.id) }
            if let actFailure {
                Text(actFailure).font(.meta).foregroundStyle(Palette.flag).padding(.horizontal, Metrics.Spacing.s)
                    .messageSide(isMine: isMine).transition(.opacity)
            }
        }
    }

    private static func mark(of kind: ChatMessage.Unavailable.Kind) -> Glyph.Mark {
        switch kind {
        case .photo: .photo
        case .video: .camera
        case .voice: .wave
        case .file: .doc
        case .location: .pin
        case .sticker, .message, .unknown: .bubble
        }
    }

    /// Its reactions as the page read them, his own as he just changed it.
    private var reactions: [ReactionPills.Reaction] {
        var shown = message.reactions.compactMap { reaction -> ReactionPills.Reaction? in
            guard reaction.mine, let reacting else {
                return .init(emoji: reaction.key, who: reaction.names, isMine: reaction.mine)
            }
            if case .removing(isSent: false) = reacting {
                return .init(emoji: reaction.key, who: reaction.names, isMine: true, isPending: true)
            }
            // ponytail: his name taken as the last of its names; only their count shows.
            let others = Array(reaction.names.dropLast())
            return others.isEmpty ? nil : .init(emoji: reaction.key, who: others, isMine: false)
        }
        if case .adding(let key, let isSent) = reacting {
            if let i = shown.firstIndex(where: { $0.emoji == key }) {
                shown[i] = .init(emoji: key, who: shown[i].who + [GlanceCopy.you], isMine: true, isPending: !isSent)
            } else {
                shown.append(.init(emoji: key, who: [GlanceCopy.you], isMine: true, isPending: !isSent))
            }
        }
        return shown
    }

    /// His reaction on it now, as he just changed it.
    private var mine: String? {
        switch reacting {
        case .adding(let key, _): key
        case .removing: nil
        case nil: message.reactions.first(where: \.mine)?.key
        }
    }

    /// What it says in his language, in its bubble; nil on his own and where he hid it.
    private var translation: ChatTranslation? {
        guard let translation = message.translation, let words = message.translatable,
            translationVisibility.isShown(automatically: isTranslated)
        else { return nil }
        return ChatTranslation(translation: translation, original: words, ink: look.ink(.theirs))
    }

    /// The one photo or video its words caption, drawn inside their bubble; nil where the network sends the words apart
    /// (Messages.app) or it carries more than one file.
    private var captioned: ChatFile? {
        guard !displayText.isEmpty, !look.isCaptionApart, message.files.count == 1, let only = message.files.first,
            only.kind == .photo || only.kind == .video
        else { return nil }
        return only
    }

    /// One file: a GIF's loop, else its bubble; a photo, video or document opens full page on a tap.
    @ViewBuilder private func file(_ file: ChatFile, isCaptioned: Bool = false) -> some View {
        let isFirst = opensRun && file.token == message.files.first?.token
        let isLast = closesRun && file.token == message.files.last?.token && shownText.isEmpty
        if file.kind == .gif, file.present {
            // Loading, playing or failed: one tile, its size from the data (`ChatTile`).
            let tile = Self.tile(of: file)
            let shape = look.bubble(isMine: isMine, isFirstOfRun: isFirst, isLastOfRun: isLast)
            Group {
                if let pageID, page.isLoopUnread(file.token, on: pageID) {
                    FileBubble(
                        kind: .video, name: ChatPage.word(of: file.kind), look: look, isMine: isMine,
                        isFirstOfRun: isFirst, isLastOfRun: isLast, hasFailed: true,
                        failedWords: "Couldn’t load this GIF", open: open,
                        isHighlighted: isHighlighted && !isCaptioned, tile: tile)
                } else {
                    ZStack {
                        Palette.tint
                        if let pageID, let url = page.loop(of: file.token, on: pageID) {
                            LoopingVideo(url: url, open: open, fills: true)
                                .transition(.opacity)
                        }
                    }
                    .frame(width: tile.width, height: tile.height)
                    .clipShape(shape)
                    .motion(Motion.standard, value: pageID.flatMap { page.loop(of: file.token, on: $0) })
                    .overlay { messageHighlight(shape, isHighlighted && !isCaptioned) }
                }
            }
            .frame(maxWidth: .infinity, alignment: isMine ? .trailing : .leading)
            .accessibilityLabel("GIF")
            .task(id: file.token) {
                guard let pageID else { return }
                await page.keepLoop(file, form: .playable, named: "loop.mp4", on: pageID)
            }
        } else if file.kind == .voice, file.present {
            VoiceNoteBubble(
                token: file.token, durationMs: message.voice?.durationMs ?? 0, transcript: message.voice?.transcript,
                state: message.voice?.state, look: look, isMine: isMine, isFirstOfRun: isFirst, isLastOfRun: isLast,
                read: { try await page.readFile(token: $0, form: .playable) },
                loadWords: { await messaging.voiceNoteWords(of: message.id) },
                isHighlighted: isHighlighted, translation: translation)
        } else {
            let thumb = thumbnail(file.token)
            Button {
                // Full size only here, on his tap: the page grows out of the tile, its thumb shown until the file comes.
                // Photos page across visible photos in the loaded chat window; other files open alone.
                let presentation: FilePresentation
                if file.kind == .photo {
                    let photos = page.shown
                        .filter { $0.look.body != .hidden }
                        .flatMap(\.message.files)
                        .filter { $0.kind == .photo && $0.present }
                        .map { photo in
                            FileItem(
                                name: photo.name ?? ChatPage.word(of: photo.kind),
                                source: .chat(photo.token),
                                preview: thumbnail(photo.token)
                            )
                        }
                    if let initialIndex = photos.firstIndex(where: { $0.id == "chat:\(file.token)" }), photos.count > 1
                    {
                        presentation = FilePresentation(items: photos, initialIndex: initialIndex)
                    } else {
                        presentation = FilePresentation(
                            name: file.name ?? ChatPage.word(of: file.kind), source: .chat(file.token), preview: thumb)
                    }
                } else {
                    presentation = FilePresentation(
                        name: file.name ?? ChatPage.word(of: file.kind), source: .chat(file.token), preview: thumb)
                }
                door.open(.file(presentation), zoom: .from(zoomID(zoomScope, file.token)))
            } label: {
                FileBubble(
                    kind: Self.kind(of: file), name: file.name ?? ChatPage.word(of: file.kind), size: file.size,
                    look: look, isMine: isMine, isFirstOfRun: isFirst, isLastOfRun: isLast, decodedThumb: thumb,
                    hasFailed: failedThumbnails.contains(file.token), isPresent: file.present, open: open,
                    isCaptioned: isCaptioned,
                    isHighlighted: isHighlighted && !isCaptioned,
                    tile: Self.tile(of: file)
                )
            }
            .buttonStyle(.plain)
            .pageZoomSource(zoomID(zoomScope, file.token))
            .disabled(!file.present)
            .accessibilityHint("Opens the file")
        }
    }

    private var quote: MessageQuote? {
        guard let reply = message.replyTo else { return nil }
        // A photo with no words of its own is quoted by what it is.
        let words = reply.preview.flatMap { $0.isEmpty ? nil : $0 }
        let preview =
            reply.gone
            ? GlanceCopy.deleted : words ?? reply.kind.map { ChatPage.word(of: Self.fileKind(of: $0)) } ?? ""
        return MessageQuote(sender: reply.senderName, preview: preview) { jump(reply.id, message.chat) }
    }

    // MARK: Long press

    /// The message lifted (owner's ruling, 9 Dec; pick `messaging-message-menu`): the reaction bar over it where the chat
    /// takes reactions, then Reply, Edit, Unsend, Forward…, Translate as its chat takes them now (`ChatMessage.acts`),
    /// Copy, Copy image, Hide in Life ("Only in Life") or Show in Life again, and Open in <app> where the phone has it. Life out of
    /// reach, every act that asks Life is off; the message's network not `ok` too, every act that goes to the chat (D18).
    private var focused: FocusedMessage {
        let photos = message.files.filter { $0.kind == .photo && $0.present }.map(\.token)
        let isOff = reachability.isOutOfReach
        var acts = message.acts(
            takes: chat.takes(in: message.chat), isTranslated: isTranslated, now: reachability.now()
        ).map {
            entry($0, isOff: !canAct)
        }
        if messaging.isUnpairedToSend {
            acts.insert(
                .init(title: PhoneCopy.pairAgainToSend) { door.openSettings(.phone(.pair), zoom: .system) }, at: 0)
        }
        if !message.text.isEmpty {
            acts.append(
                .init(title: GlanceCopy.copy, isTile: true, mark: .copy) { UIPasteboard.general.string = message.text })
        }
        if !photos.isEmpty {
            acts.append(.init(title: PhoneCopy.copyImages(photos.count), mark: .photo) { copy(photos) })
        }
        acts.append(
            item.look.body == .hidden
                ? .init(title: PhoneCopy.showInLifeAgain, mark: .undo, isEnabled: !isOff) { hide(false) }
                : .init(
                    title: PhoneCopy.hideInLife, mark: .minus, isEnabled: !isOff
                ) { hide(true) })
        if let open,
            open.isShown(isInstalled: { isAppInstalled($0, isEveryAppInstalled: isEveryAppInstalled) })
        {
            acts.append(.init(title: open.label, mark: .open) { ChatOpenLink.follow(open, toasts: toasts) })
        }
        return FocusedMessage(
            id: message.id, frame: drawnAt.frame(in: pageView()), isMine: isMine, when: when,
            acts: acts,
            bubble: AnyView(drawn), bar: AnyView(bar))
    }

    /// One of its message acts as its menu's entry.
    private func entry(_ act: MessageAct, isOff: Bool) -> MessageFocusAct {
        switch act {
        case .reply:
            return MessageFocusAct(title: PhoneCopy.reply, isTile: true, mark: .reply, isEnabled: !isOff, run: reply)
        case .edit:
            return MessageFocusAct(title: GlanceCopy.edit, mark: .pencil, isEnabled: !isOff, run: edit)
        case .unsend(let window):
            return MessageFocusAct(
                title: UICopy.unsendForEveryone, mark: .undo, isDestructive: true, isEnabled: !isOff
            ) { confirmUnsend(window: window) }
        case .forward:
            return MessageFocusAct(
                title: PhoneCopy.forward, isTile: true, mark: .forward, isEnabled: !isOff
            ) { door.open(.forward(ForwardPresentation(message: message)), zoom: .system) }
        case .translate:
            return MessageFocusAct(
                title: translationVisibility.isShown(automatically: isTranslated)
                    ? "Hide translation" : "Show translation", mark: .translate
            ) {
                Motion.animate(Motion.standard) { translationVisibility.toggle(automatically: isTranslated) }
            }
        }
    }

    /// The reaction bar over it, where its chat takes reactions now and it is a message one reacts to.
    @ViewBuilder private var bar: some View {
        if canAct, item.look.body == .bubble, !isLine, !isCall,
            let quick = chat.takes(in: message.chat)?.reaction.quick(mostUsed: mostUsed, mine: mine)
        {
            ReactionBar(
                quick: quick, mine: mine,
                pick: { key in
                    focus(nil)
                    react(key)
                },
                unreact: {
                    focus(nil)
                    unreact()
                },
                more: {
                    focus(nil)
                    isPickingEmoji = true
                })
        }
    }

    /// His reactions on this page, most used first.
    private var mostUsed: [String] {
        let counts = Dictionary(
            page.messages.flatMap(\.reactions).filter(\.mine).map { ($0.key, 1) }, uniquingKeysWith: +)
        return counts.sorted { ($0.value, $1.key) > ($1.value, $0.key) }.map(\.key)
    }

    /// Whether his computer translates it for him.
    private var isTranslated: Bool { message.translation != nil }

    private var canReply: Bool {
        chat.takes(in: message.chat)?.reply == true && canAct && !isLine && !isCall && message.deleted == nil
    }

    /// Whether an act going to its chat may go now (`canSend`: paired to send, Life in reach, the network `ok`).
    private var canAct: Bool { messaging.canSend(in: page.target, through: message.chat.source) }

    /// Reply: his field quotes it.
    private func reply() {
        Motion.animate(Motion.keyboard) {
            composers[page.target].target = .reply(message.id)
        }
    }

    /// Edit: his field holds its words, Send replacing it (`replacesMessage`); what he was writing comes back after.
    private func edit() {
        composers[page.target].edit(message.id, in: message.chat, words: message.text)
    }

    /// His reaction `key`: a typed card in its own chat, at half strength until it went; Life's refusal under it.
    private func react(_ key: String) {
        page.react(key, on: message.id, animate: { Motion.animate(Motion.react, $0) }) { [messaging, message, page] in
            await messaging.react(key, on: message, in: page.target).whyNotSent.map { "Reaction not sent: \($0)" }
        }
    }

    /// His reaction taken back (`act_in_chat` unreact).
    private func unreact() {
        guard let key = mine else { return }
        page.unreact(on: message.id, animate: { Motion.animate(Motion.react, $0) }) { [messaging, message] in
            Self.why(await messaging.act(.unreact(key, on: message))).map { "Reaction not removed: \($0)" }
        }
    }

    /// Unsend asks first, naming how long the chat allows it; only his yes asks Life, `confirmed`.
    private func confirmUnsend(window: Int?) {
        let app = NetworkName.name(message.chat.source)
        let allowed = window.map { seconds in
            let span = Duration.seconds(seconds).formatted(
                .units(allowed: [.days, .hours, .minutes], width: .wide, maximumUnitCount: 1))
            return " \(app) allows it up to \(span) after sending."
        }
        door.open(
            .confirm(
                .init(
                    title: PhoneCopy.unsendForEveryone,
                    message:
                        "This asks the network to remove the message from \(app) for everyone in this chat.\(allowed ?? "")",
                    action: UICopy.unsendForEveryone,
                    isDestructive: true
                ) {
                    // Gone: it stays "You unsent this message"; refused, it comes back with Life's reason.
                    page.unsend(message.id, animate: { Motion.animate(Motion.standard, $0) }) { [messaging, message] in
                        Self.why(await messaging.act(.unsend(message))).map { "Not unsent: \($0)" }
                    }
                }), zoom: .system)
    }

    /// Why a chat act didn't go, in Life's words; nil once done.
    private static func why(_ end: ChatActEnd) -> String? {
        switch end {
        case .done: nil
        case .notDone(let why): why
        case .unsure(let why): "May not have worked: \(why)"
        case .outOfReach: "Life or the chat’s app is out of reach"
        }
    }

    /// A thumb decoded for this row, or kept from an earlier pass: a row scrolled back into view draws its picture at
    /// once, never its spinner again.
    private func thumbnail(_ token: String) -> UIImage? { thumbnails[token] ?? Thumbnails.image(token) }

    /// Each thumb read once and decoded once while the app runs (`Thumbnails`); URLCache keeps the bytes.
    private func readThumbnails() async {
        let tokens =
            message.files.filter { $0.present && ($0.kind == .photo || $0.kind == .video) }.map(\.token)
            + [message.link?.image].compactMap(\.self)
        for token in tokens where thumbnail(token) == nil {
            guard !Task.isCancelled else { return }
            let image: UIImage?
            do {
                image = await ImageDecoding.image(
                    try await page.readFile(token: token, form: .thumb), maxPixels: Thumbnails.maxPixels)
            } catch {
                // Life has no thumb to give: its tile says it couldn't load.
                image = nil
            }
            guard !Task.isCancelled else { return }
            if let image {
                Thumbnails.keep(image, for: token)
                // Fades in over its tile's tint (a link's picture too); a thumb already decoded shows at once.
                Motion.animate(Motion.standard) { thumbnails[token] = image }
            } else {
                failedThumbnails.insert(token)
            }
        }
    }

    /// The photos themselves (`form=full`), not their thumbs.
    private func copy(_ photos: [String]) {
        Task {
            var images: [UIImage] = []
            for token in photos {
                if let data = try? await page.readFile(token: token, form: .full),
                    let image = UIImage(data: data)
                {
                    images.append(image)
                }
            }
            if !images.isEmpty { UIPasteboard.general.images = images }
        }
    }

    private func hide(_ isHidden: Bool) { Task { await page.hide(message, isHidden: isHidden) } }

    // MARK: Mapping

    private static func kind(of file: ChatFile) -> FileKind {
        switch file.kind {
        case .photo: .photo
        case .video, .gif: .video
        case .voice: .audio
        case .sticker, .file, .unknown: file.mime == "application/pdf" ? .pdf : .document
        }
    }

    private static func fileKind(of kind: ChatMessage.Kind) -> ChatFile.Kind {
        switch kind {
        case .photo: .photo
        case .video: .video
        case .gif: .gif
        case .voice: .voice
        case .sticker: .sticker
        default: .file
        }
    }

    /// A photo, video or GIF's tile, from its data alone (`ChatTile`).
    private static func tile(of file: ChatFile) -> CGSize {
        ChatTile.size(width: file.width, height: file.height, side: Metrics.Chat.thumb)
    }
}

/// Where a message is drawn in its page, computed lazily on long press from its mounted `UIView` so scrolling incurs
/// zero per-frame geometry callbacks.
@MainActor private final class DrawnAt {
    weak var view: UIView?

    func frame(in container: UIView?) -> CGRect {
        guard let view else { return .zero }
        return view.convert(view.bounds, to: container)
    }
}
