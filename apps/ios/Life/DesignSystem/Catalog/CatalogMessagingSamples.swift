#if DEBUG
    import LifeWire
    import AVFoundation
    import ImageIO
    import Incidents
    import LifeMessaging
    import LifeNavigation
    import LifeUI
    import SwiftUI
    import UniformTypeIdentifiers
    import Wire

    extension CatalogView {
        /// The samples' chat open links, as §9.2 sends them.
        private static func chatOpen(_ label: String, _ url: String, fallback: String? = nil) -> ChatOpen {
            ChatOpen(
                label: label, url: URL(string: url) ?? URL(filePath: "/"), fallback: fallback.flatMap(URL.init(string:))
            )
        }
        private static let whatsApp = chatOpen("Open in WhatsApp", "whatsapp://send?phone=33600000000")
        private static let telegram = chatOpen("Open in Telegram", "tg://resolve?domain=lena_moreau")

        private static func review(_ bubble: ComposerBubble) -> some View {
            TranslationReviewOverlay(
                review: TranslationReview(
                    his: "English", theirs: "Thai", look: .of("whatsapp"), isDraft: false, indices: [0],
                    bubbles: [bubble],
                    count: 1,
                    confirm: {}, retry: {}, edit: {})
            )
            .frame(height: Metrics.phoneWidth)
        }

        /// Messaging's pieces over made-up chats (§10.7), each state a screen shows.
        var messagingSamples: [Sample] {
            let ana = ChatFace(Self.people[0])
            let group = (Self.people + Self.people + [Self.people[0]]).map(ChatFace.init)
            let whatsapp = ChatLook.of("whatsapp")
            return [
                Sample("MessageBubble", route: ("messaging", 0)) {
                    // A run of theirs (only its last takes the foot corner), his sent one, and his draft, per network.
                    ForEach(ChatColours.networks, id: \.self) { network in
                        let look = ChatLook.of(network)
                        VStack(spacing: Metrics.Spacing.optical) {
                            MessageBubble(tone: .theirs, look: look, isLastOfRun: false) {
                                Text("Are you coming Sunday?")
                            }
                            .font(.line).messageSide(isMine: false)
                            MessageBubble(tone: .theirs, look: look) { Text("We start at 10") }
                                .font(.line).messageSide(isMine: false)
                            MessageBubble(tone: .sent, look: look) { Text("Yes, see you there") }
                                .font(.line).messageSide(isMine: true)
                            MessageBubble(tone: .washed, look: look, isDashed: true) {
                                Text("A draft, dashed until sent")
                            }
                            .font(.line).messageSide(isMine: true)
                        }
                    }
                },
                Sample("StackedFaces", route: ("messaging", 1)) {
                    HStack(spacing: Metrics.Spacing.l) {
                        StackedFaces(faces: Array(group.prefix(2)))
                        StackedFaces(faces: Array(group.prefix(3)))
                        StackedFaces(faces: group)
                        StackedFaces(faces: group, size: Metrics.Chat.headFace)
                    }
                },
                Sample("ChatListRow", route: ("messaging", 2)) {
                    // New, pinned, an organization, a group someone types in, his draft, muted with news, marked unread, a refused mark.
                    VStack(spacing: Metrics.Spacing.zero) {
                        ChatListRow(
                            avatar: ChatFace(name: "Lena Moreau"), networks: ["whatsapp"], time: "08:12",
                            preview: "See you at 6, I'll bring the keys and the bottle opener we forgot last time",
                            unread: 3, isPinned: true)
                        ChatListRow(
                            avatar: ChatFace(name: "Lena Moreau"), networks: ["imessage"], time: "07:40",
                            preview: "You: perfect", isPinned: true)
                        ChatListRow(
                            avatar: ChatFace(name: "North Sails", kind: .organization), networks: ["whatsapp"],
                            time: "Tue", preview: "Your sail is ready")
                        ChatListRow(
                            avatar: ChatFace(name: "Climbing Sundays", isGroup: true), networks: ["telegram"],
                            time: "Tue",
                            preview: "Sara: Photo", typing: "Sara is typing")
                        ChatListRow(
                            avatar: ChatFace(name: "Sara"), networks: ["imessage", "whatsapp"],
                            time: "Mon", preview: "You: thanks!", draft: "8 works for me")
                        ChatListRow(
                            avatar: ChatFace(name: "Building 4B", isGroup: true), networks: ["whatsapp"], time: "Sun",
                            preview: "Noor: the lift is fixed", previewMark: .photo, unread: 24, isMuted: true,
                            members: 20)
                        ChatListRow(
                            avatar: ChatFace(name: "Lena Moreau"), networks: ["instagram"], time: "1 Dec",
                            preview: "Voice message", previewMark: .wave, isMarkedUnread: true)
                        ChatListRow(
                            avatar: ChatFace(name: "+66 81 234 5678"), networks: ["line"], time: "30 Nov",
                            preview: "Missed call", failure: "Not archived: your computer isn't answering")
                    }
                },
                Sample("ChatPageHead", route: ("messaging", 3)) {
                    ForEach([false, true], id: \.self) { isTyping in
                        // As a chat page draws it: the head and its networks' own apps in the bar.
                        SheetRouter {
                            ScrollView {
                                MessageBubble(tone: .theirs, look: isTyping ? whatsapp : .of("telegram")) {
                                    Text("We start at 10")
                                }
                                .font(.line).messageSide(isMine: false)
                                .padding(.horizontal, Metrics.Spacing.l)
                            }
                            .scrollDisabled(true)
                            .containerBackground(Palette.bg, for: .navigation)
                            .navigationBarTitleDisplayMode(.inline)
                            .chatPageHead(
                                ChatPageHead(
                                    avatar: isTyping ? ana : ChatFace(name: "Climbing Sundays", isGroup: true),
                                    subline: isTyping ? "WhatsApp" : "Telegram · 7 people", isTyping: isTyping,
                                    opens: isTyping
                                        ? [
                                            .init(network: "whatsapp", open: Self.whatsApp),
                                            .init(
                                                network: "imessage", open: Self.chatOpen("Open Messages", "messages://")
                                            ),
                                        ] : [.init(network: "telegram", open: Self.telegram)]))
                        }
                        .frame(height: Metrics.listRow * 3)
                    }
                },
                Sample("PlatformFilterBar", route: ("messaging", 4)) {
                    // Out to the screen's edges, past the gallery's gutter, as the list draws it.
                    PlatformFilterBarSample().padding(.horizontal, -Metrics.Spacing.l)
                },
                Sample("ReactionPills", route: ("messaging", 5)) {
                    MessageBubble(tone: .theirs, look: whatsapp) { Text("We start at 10") }.font(.line)
                        .reactions([
                            .init(emoji: "👍", who: ["You", "Sara"], isMine: true),
                            .init(emoji: "😂", who: ["Lena Moreau"], isMine: false),
                        ])
                        .messageSide(isMine: false)
                    MessageBubble(tone: .sent, look: whatsapp) { Text("Yes") }.font(.line)
                        .reactions([.init(emoji: "❤️", who: ["Lena Moreau"], isMine: false)], isOnMine: true)
                        .messageSide(isMine: true)
                },
                Sample("TypingDots", route: ("messaging", 6)) {
                    HStack(alignment: .bottom, spacing: Metrics.Spacing.xs) {
                        ana.drawn(size: Metrics.Chat.headFace)
                        MessageBubble(tone: .theirs, look: whatsapp) { TypingDots() }
                    }
                },
                Sample("FileBubble", route: ("messaging", 7)) {
                    FileBubble(kind: .photo, name: "IMG_2041.jpg", look: whatsapp, thumb: Self.samplePhoto)
                    FileBubble(kind: .video, name: "clip.mp4", look: whatsapp, isMine: true, thumb: Self.samplePhoto)
                    FileBubble(kind: .photo, name: "IMG_2042.jpg", look: whatsapp)
                    FileBubble(
                        kind: .photo, name: "IMG_2043.jpg", look: whatsapp, hasFailed: true,
                        open: Self.whatsApp)
                    FileBubble(kind: .pdf, name: "Lease.pdf", size: 482_000, look: whatsapp, isMine: true)
                    FileBubble(
                        kind: .photo, name: "IMG_2044.jpg", look: whatsapp, isPresent: false,
                        open: Self.whatsApp)
                },
                Sample("StickerView", route: ("messaging", 8)) {
                    HStack {
                        StickerView(format: .image, alt: "❤️", token: "sample-image") { _ in Self.sampleAnimatedImage }
                        StickerView(format: .lottie, alt: "⭐", token: "sample-lottie") { _ in
                            Data(Self.sampleLottie.utf8)
                        }
                    }
                    HStack {
                        // No page holds a video sticker here, and an unknown format: both show their alt.
                        StickerView(format: .video, alt: "🐱", token: "sample-video") { _ in Data() }
                        StickerView(format: .unknown, alt: "🎉", token: "sample-unknown") { _ in Data() }
                    }
                },
                Sample("LoopingVideo", route: ("messaging", 9)) {
                    // A GIF's loop from its page's file; none in the gallery, so what it says when it can't play.
                    LoopingVideo(url: URL(filePath: "/dev/null"), open: Self.whatsApp)
                },
                Sample("CallCard", route: ("messaging", 10)) {
                    let sampleAt = Date(timeIntervalSince1970: 1_765_314_240)
                    VStack(spacing: Metrics.Spacing.s) {
                        CallCard(
                            call: ChatCall(seconds: 0, video: true, missed: true), at: sampleAt, look: whatsapp)
                        CallCard(
                            call: ChatCall(seconds: 720, video: false, missed: false), at: sampleAt, look: whatsapp,
                            isMine: true)
                        CallCard(
                            call: ChatCall(seconds: 0, video: false, missed: true), at: sampleAt, look: whatsapp,
                            isMine: true)
                        CallCard(
                            call: ChatCall(seconds: 0, video: false, missed: false), at: sampleAt, look: whatsapp)
                        CallCard(
                            call: ChatCall(seconds: nil, video: true, missed: false), at: sampleAt, look: whatsapp)
                    }
                },
                Sample("DeletedLine", route: ("messaging", 11)) {
                    VStack(spacing: Metrics.Spacing.m) {
                        DeletedLine(text: "Never mind, found it", look: whatsapp)
                        DeletedLine(text: "Wrong chat, sorry", isMine: true, look: whatsapp)
                    }
                },
                Sample("DateSeparator", route: ("messaging", 12)) {
                    VStack(spacing: Metrics.Spacing.s) {
                        DateSeparator(day: "Today", time: "09:12")
                        DateSeparator(day: "Tue 3 Dec", time: "19:46")
                    }
                },
                Sample("UnreadDivider", route: ("messaging", 13)) { UnreadDivider() },
                Sample("VoiceNoteBubble", route: ("messaging", 17)) {
                    let words: [[Int64]] = [
                        [0, 400, 4], [500, 900, 3], [1000, 1300, 3], [1400, 1800, 5], [2000, 2600, 6],
                    ]
                    VoiceNoteBubble(
                        token: "sample-voice-1", durationMs: 8000, transcript: "I'll be late, start without me",
                        look: whatsapp, read: { _ in Self.sampleVoiceNote }, loadWords: { words })
                    VoiceNoteBubble(
                        token: "sample-voice-2", durationMs: 14000, transcript: nil, look: whatsapp, isMine: true,
                        read: { _ in Self.sampleVoiceNote }, loadWords: { nil })
                    VoiceNoteBubble(
                        token: "sample-voice-3", durationMs: 5000, transcript: "Call me when you land",
                        look: .of("telegram"), read: { _ in throw CancellationError() }, loadWords: { nil })
                },
                Sample("ReactionBar", route: ("messaging", 18)) {
                    // Any emoji (his most used, his own lit, "+"), and a chat that takes only three.
                    if let any = ChatTakes.Reactions.any.quick(mostUsed: ["🔥", "👍"], mine: "❤️") {
                        ReactionBar(quick: any, mine: "❤️", pick: { _ in }, unreact: {})
                    }
                    if let only = ChatTakes.Reactions.only(["👍", "❤️", "😂"]).quick(mostUsed: [], mine: nil) {
                        ReactionBar(quick: only, pick: { _ in }, unreact: {})
                    }
                },
                Sample("TranslationReviewOverlay", route: ("messaging", 19)) {
                    // It says the same; a joke lost; still translating.
                    Self.review(
                        .init(
                            words: "See you tomorrow at 10", translated: "พรุ่งนี้เจอกันสิบโมงนะ",
                            translatedFrom: "See you tomorrow at 10", backTranslation: "See you at ten tomorrow"))
                    Self.review(
                        .init(
                            words: "I lost interest 😂", translated: "หมดความสนใจแล้ว 😂",
                            translatedFrom: "I lost interest 😂", backTranslation: "I stopped being interested 😂",
                            differs: "Your joke on “interest” doesn’t work in Thai."))
                    Self.review(.init(words: "On my way"))
                },
                Sample("TranslateKey", route: ("messaging", 19)) {
                    HStack {
                        TranslateKey(translation: .init(language: "Thai", isOn: .constant(true)))
                        TranslateKey(translation: .init(language: "Thai", isOn: .constant(false)))
                    }
                },
                Sample("NotSentBubble", route: ("messaging", 21)) {
                    NotSentBubble(
                        text: "On my way", outcome: .notSent(line: "Not sent: WhatsApp is signed out"),
                        look: whatsapp)
                    NotSentBubble(
                        text: "Running late", outcome: .notSent(line: "Not sent: WhatsApp did not answer"),
                        look: whatsapp, isRetrying: true)
                    NotSentBubble(
                        text: "See this one", outcome: .notSent(line: "Not sent: that message was deleted"),
                        look: whatsapp, isFinal: true)
                    NotSentBubble(
                        text: "Almost there",
                        outcome: .notSent(line: "Not sent: Life isn’t allowed to use Messages on your computer"),
                        look: .of("imessage"), recovery: .allowAutomation(.messages))
                    NotSentBubble(text: "Save me a seat", outcome: .restOfRun, look: whatsapp)
                    NotSentBubble(
                        text: "Booked for Sunday", outcome: .mayHaveGone(app: "Telegram", open: Self.telegram.url),
                        look: .of("telegram"))
                },
                Sample("ForwardPreview", route: ("messaging", 22)) {
                    ForwardPreview(
                        chatName: "Lena Moreau", network: "whatsapp", lastLine: "Lena: see you then",
                        words: "The climbing gym opens at 9 on Sunday", files: ["route-map.pdf"], look: whatsapp
                    ) {}
                    ForwardPreview(
                        chatName: "Sara", network: "telegram", lastLine: nil, words: "Dinner at 8?",
                        look: .of("telegram")
                    ) {}
                    ForwardPreview(
                        chatName: "Lena Moreau", network: "whatsapp", lastLine: "Lena: running late",
                        words: "The climbing gym opens at 9 on Sunday", look: whatsapp,
                        refusal: "That message changed since you previewed it"
                    ) {}
                },
                Sample("FieldBar", route: ("messaging", 23)) {
                    FieldBar(kind: .replying(to: "Lena", quote: "Are you coming Sunday?")) {}
                    FieldBar(kind: .editingMessage(original: "See you at 10")) {}
                    FieldBar(kind: .editingDraft(message: 2, of: 3)) {}
                    FieldBar(kind: .changingDraft, quickEdits: ["Shorter", "Warmer"]) {}
                    FieldBar(kind: .changingDraft, isBusy: true) {}
                    FieldBar(kind: .writingDraft) {}
                },
                Sample("ChatListEmpty", route: ("messaging", 16)) {
                    ChatListEmpty(
                        title: "Connect your chats",
                        message: "Read and answer them here", action: ("Choose an app", { _ in }))
                    ChatListEmpty(title: "No chats on Instagram yet", message: "Chats from Instagram show here")
                },
                Sample("OpenInAppLink", route: ("messaging", 14)) {
                    // Its one use besides `ChatOpenLink`: a draft that may have gone, checked in its chat.
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        Text("May have gone").font(.meta).foregroundStyle(Palette.flag)
                        OpenInAppLink("Check in Telegram", url: Self.telegram.url)
                    }
                },
                Sample("TextBubble", route: ("messaging", 17)) {
                    // A run of theirs, then his: a quote, a link, "Edited", how far it went; then one hidden in Life, shown.
                    VStack(spacing: Metrics.Spacing.optical) {
                        TextBubble(
                            text: "Are we still on for Sunday?", look: whatsapp, isLastOfRun: false)
                        TextBubble(
                            text: "The route is on example.com/routes/north-face", look: whatsapp, isFirstOfRun: false,
                            isLastOfRun: false)
                        TextBubble(
                            text: "Meet at 12 rue des Tilleuls, 69002 Lyon, or call +33 6 12 34 56 78", look: whatsapp,
                            isFirstOfRun: false, addresses: ["12 rue des Tilleuls, 69002 Lyon"], media: { EmptyView() })
                        MessageCaption(openVersions: {}, isMine: false)
                    }
                    VStack(spacing: Metrics.Spacing.optical) {
                        TextBubble(
                            text: "Yes, 10 at the gym", look: whatsapp, isMine: true, isLastOfRun: false,
                            quote: MessageQuote(sender: "Lena Moreau", preview: "Are we still on for Sunday?"))
                        TextBubble(text: "Bring the rope", look: whatsapp, isMine: true)
                        MessageCaption(status: MessageCaption.status(.read), isMine: true)
                    }
                    TextBubble(text: "Sent", look: .of("telegram"), isMine: true)
                    TextBubble(text: "Wrong chat", look: whatsapp).hiddenInLife(isMine: false)
                },
                Sample("SenderName", route: ("messaging", 18)) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                        ForEach(Array(["Lena Moreau", "Sara Okafor", "Tom Ruiz"].enumerated()), id: \.offset) {
                            tone, name in
                            SenderName(name: name, tone: tone)
                        }
                    }
                },
                Sample("NewMessagesPill", route: ("messaging", 19)) {
                    HStack(spacing: Metrics.Spacing.m) {
                        NewMessagesPill(waiting: .messages(1)) {}
                        NewMessagesPill(waiting: .messages(3)) {}
                        NewMessagesPill(waiting: .unread(2, isAbove: true)) {}
                        NewMessagesPill(waiting: .unread(1, isAbove: false)) {}
                        NewMessagesPill(waiting: .reaction("❤️")) {}
                        NewMessagesPill(waiting: .draft) {}
                        NewMessagesPill(waiting: .nothing) { /* a sample */  }
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, Metrics.Spacing.m)
                    .background(Self.samplePhoto.flatMap(UIImage.init(data:)).map { Image(uiImage: $0).resizable() })
                },
                Sample("MessageFocus", route: ("messaging", 20)) {
                    // A long-pressed message, lifted over its page: the menu under it, sends' acts off until D.
                    ZStack {
                        Self.samplePhoto.flatMap(UIImage.init(data:)).map { Image(uiImage: $0).resizable() }
                        if let id = MessageRef("msg:whatsapp|whatsapp:sample/1") {
                            MessageFocus(
                                FocusedMessage(
                                    id: id,
                                    frame: CGRect(x: Metrics.Spacing.l, y: Metrics.Spacing.l, width: 200, height: 40),
                                    isMine: false, when: "Today 21:04",
                                    acts: [
                                        .init(title: PhoneCopy.reply, isTile: true, mark: .reply),
                                        .init(title: GlanceCopy.copy, isTile: true, mark: .copy),
                                        .init(title: PhoneCopy.hideInLife, mark: .minus),
                                    ],
                                    bubble: AnyView(
                                        MessageBubble(tone: .theirs, look: whatsapp) { Text("We start at 10") }.font(
                                            .line
                                        )
                                        .frame(maxWidth: .infinity, alignment: .leading))
                                )
                            ) {}
                        }
                    }
                    .frame(height: Metrics.listRow * 6)
                    .clipShape(.rect(cornerRadius: Metrics.Radius.block))
                },
                Sample("ChatInfoContent", route: ("messaging", 21)) {
                    // A 1:1 pinned and muted on a network signed out, its person on the default (Quiet, the
                    // network's), its Quiet pick unconfirmed (`{}`), so back on Default; a group out of reach as its
                    // sheet shows it, the notice first (since this morning); a merged chat no list holds.
                    ChatInfoContent(
                        avatar: ChatFace(name: "Lena Moreau"), subline: "WhatsApp", networks: ["whatsapp"],
                        open: Self.whatsApp,
                        networkNotices: [
                            ChatNetworkNotice(title: "WhatsApp sending paused", source: "whatsapp", reach: nil)
                        ],
                        marks: .init(isPinned: true, mute: "Until 21:04"),
                        person: .init(name: "Lena Moreau"), chatDefault: .quiet, personDefault: .quiet,
                        failure: .init(row: .notify, text: "Not saved: your computer didn’t confirm it"),
                        showsHidden: false)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                        let notice = OutOfReachNotice.of(.computerNotAnswering)
                        let now = Date()
                        NoticeBlock(
                            title: notice.title,
                            message: notice.messagingLine(
                                since: Calendar.current.startOfDay(for: now).addingTimeInterval(9 * 3600 + 12 * 60),
                                now: now),
                            mark: notice.mark)
                        ChatInfoContent(
                            avatar: ChatFace(name: "Climbing Sundays", isGroup: true), subline: "Telegram · 7 people",
                            networks: ["telegram"], marks: .init(isArchived: true, isUnread: true), isMarkable: false,
                            offWhy: notice.messagingWords, showsHidden: true)
                    }
                    ChatInfoContent(
                        avatar: ChatFace(name: "Lena Moreau"), subline: "WhatsApp and iMessage",
                        networks: ["whatsapp", "imessage"], showsHidden: false)
                },
                Sample("ForwardRow", route: ("messaging", 22)) {
                    ForwardRow(avatar: ChatFace(name: "Lena Moreau"), network: "whatsapp")
                    ForwardRow(avatar: ChatFace(name: "Climbing Sundays", isGroup: true), network: "telegram")
                },
                Sample("ChatOpenLink", route: ("messaging", 15)) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                        Text("The gallery counts every app as on this phone; a tap shows what this one has.")
                            .font(.meta).foregroundStyle(Palette.muted)
                        // An exact thread is "Open in", an app's root "Open" (§9.2): the label says where a tap lands.
                        ChatOpenLink(open: Self.whatsApp)
                        ChatOpenLink(
                            open: Self.chatOpen(
                                "Open in Instagram", "https://ig.me/m/lena.moreau", fallback: "instagram://direct-inbox"
                            ))
                        ChatOpenLink(open: Self.chatOpen("Open LINE", "line://"))
                    }
                },
                Sample("CompactTabBar", route: ("messaging", 24)) {
                    // Life chosen with a few unread chats; Messaging chosen past 99; Search chosen.
                    CompactTabBar(selection: .constant(.life), unreadChats: 3)
                    CompactTabBar(selection: .constant(.messaging), unreadChats: 120)
                    CompactTabBar(selection: .constant(.search), unreadChats: 0)
                },
                Sample("CompactTabs", route: ("messaging", 25)) {
                    // The bar as the tab view draws it, on a door of its own so a tap never switches the app's tab.
                    CompactTabs().environment(OutsideThreadDoor()).environment(\.areCompactTabsShown, true)
                },
                Sample("CompactTabsSlot", route: ("messaging", 26)) {
                    // The room a tab keeps under its field, outlined: shown, then gone while the keyboard is up.
                    ForEach([true, false], id: \.self) { isShown in
                        CompactTabsSlot(layer: AppTab.life.rawValue).environment(OutsideThreadDoor()).environment(
                            \.areCompactTabsShown, isShown
                        )
                        .border(Palette.muted)
                    }
                },
                Sample("CountBadge", route: ("messaging", 27)) {
                    HStack(spacing: Metrics.Spacing.l) {
                        CountBadge(count: 3, color: Palette.unread)
                        CountBadge(count: 42, color: Palette.unread)
                        CountBadge(count: 120, color: Palette.unread)
                    }
                },
                Sample("MessageCaption", route: ("messaging", 28)) {
                    VStack(spacing: Metrics.Spacing.s) {
                        MessageCaption(status: UICopy.sending, isMine: true)
                        MessageCaption(status: MessageCaption.status(.delivered), openVersions: {}, isMine: true)
                        MessageCaption(openVersions: {}, isMine: false)
                    }
                },
                Sample("GivenBackRows", route: ("messaging", 29)) {
                    // Two messages of his that did not go, back over the field.
                    GivenBackRows(rows: .constant(["Got it", "I'll sign tonight"]))
                },
                Sample("ReadAlongWords", route: ("messaging", 30)) {
                    // Timed words, not playing (dim); then words with no timings, current (whole and lit).
                    ReadAlongWords(
                        source: ReadAlongSource(
                            audio: nil, text: "Call me when you land",
                            words: [[0, 300, 4], [350, 600, 3], [650, 1000, 5], [1050, 1300, 4], [1350, 1800, 5]]),
                        isCurrent: false
                    ) { _ in }
                    ReadAlongWords(
                        source: ReadAlongSource(audio: nil, text: "Start without me", words: nil), isCurrent: true
                    ) { _ in }
                },
            ]
        }

        /// A made-up photo: hills under a sky, a picture rather than a placeholder's mark.
        static let samplePhoto: Data? = UIGraphicsImageRenderer(size: CGSize(width: 400, height: 300)).image {
            context in
            UIColor(red: 0.55, green: 0.72, blue: 0.86, alpha: 1).setFill()
            context.fill(CGRect(x: 0, y: 0, width: 400, height: 300))
            for (colour, top) in [
                (UIColor(red: 0.42, green: 0.58, blue: 0.45, alpha: 1), 150.0),
                (UIColor(red: 0.3, green: 0.46, blue: 0.33, alpha: 1), 200.0),
            ] {
                let hill = UIBezierPath()
                hill.move(to: CGPoint(x: 0, y: 300))
                hill.addLine(to: CGPoint(x: 0, y: top + 40))
                hill.addQuadCurve(to: CGPoint(x: 400, y: top + 20), controlPoint: CGPoint(x: 180, y: top - 60))
                hill.addLine(to: CGPoint(x: 400, y: 300))
                colour.setFill()
                hill.fill()
            }
        }.jpegData(compressionQuality: 0.8)

        /// The made-up voice note as `form=playable` gives one: eight silent seconds of AAC m4a, read back as bytes.
        static let sampleVoiceNote: Data = {
            let url = URL.temporaryDirectory.appending(path: "catalog-voice.m4a")
            let settings: [String: Any] = [
                AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 8000, AVNumberOfChannelsKey: 1,
            ]
            if let format = AVAudioFormat(standardFormatWithSampleRate: 8000, channels: 1),
                let silence = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 8 * 8000),
                let file = try? AVAudioFile(forWriting: url, settings: settings)
            {
                silence.frameLength = silence.frameCapacity
                try? file.write(from: silence)
            }
            let data: Data
            do { data = try Data(contentsOf: url) } catch { data = Data() }
            return data
        }()

        /// A made-up animated GIF: a heart that beats, for ImageIO's frames.
        static let sampleAnimatedImage: Data = {
            let data = NSMutableData()
            let scales: [CGFloat] = [0.7, 0.8, 0.9, 1, 0.9, 0.8]
            guard
                let destination = CGImageDestinationCreateWithData(
                    data, UTType.gif.identifier as CFString, scales.count, nil)
            else { return Data() }
            for scale in scales {
                let side = 140 * scale
                let image = UIGraphicsImageRenderer(size: CGSize(width: 140, height: 140)).image { _ in
                    UIImage(systemName: "heart.fill")?.withTintColor(.systemPink).draw(
                        in: CGRect(x: (140 - side) / 2, y: (140 - side) / 2, width: side, height: side))
                }
                guard let frame = image.cgImage else { continue }
                CGImageDestinationAddImage(
                    destination, frame,
                    [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: 0.08]] as CFDictionary)
            }
            CGImageDestinationSetProperties(
                destination, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)
            CGImageDestinationFinalize(destination)
            return data as Data
        }()

        /// A made-up Lottie sticker: a star that turns and breathes.
        static let sampleLottie =
            #"{"v":"5.7.4","fr":30,"ip":0,"op":60,"w":140,"h":140,"layers":[{"ty":4,"ind":1,"ip":0,"op":60,"st":0,"ks":{"o":{"a":0,"k":100},"r":{"a":1,"k":[{"t":0,"s":[0],"i":{"x":[0.5],"y":[1]},"o":{"x":[0.5],"y":[0]}},{"t":60,"s":[72]}]},"p":{"a":0,"k":[70,70,0]},"a":{"a":0,"k":[0,0,0]},"s":{"a":1,"k":[{"t":0,"s":[80,80,100],"i":{"x":[0.5],"y":[1]},"o":{"x":[0.5],"y":[0]}},{"t":30,"s":[100,100,100],"i":{"x":[0.5],"y":[1]},"o":{"x":[0.5],"y":[0]}},{"t":60,"s":[80,80,100]}]}},"shapes":[{"ty":"sr","sy":1,"d":1,"pt":{"a":0,"k":5},"p":{"a":0,"k":[0,0]},"r":{"a":0,"k":0},"ir":{"a":0,"k":26},"is":{"a":0,"k":0},"or":{"a":0,"k":60},"os":{"a":0,"k":0}},{"ty":"fl","c":{"a":0,"k":[1,0.78,0.2,1]},"o":{"a":0,"k":100}}]}]}"#
    }

    private struct PlatformFilterBarSample: View {
        // periphery:ignore - read through `$`, which Periphery misses on `@State`
        @State private var selection: Set<String> = []
        @State private var rows = MessagingRows.person

        var body: some View {
            PlatformFilterBar(
                networks: [("whatsapp", 4), ("imessage", 0), ("telegram", 12), ("instagram", 1)], selection: $selection,
                rows: ChatRowsToggle(rows: rows) { rows = $0 })
        }
    }
#endif
