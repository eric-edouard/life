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
        /// The samples' chat open links, as §9.2 sends them.
        private static func chatOpen(_ label: String, _ url: String, fallback: String? = nil) -> ChatOpen {
            ChatOpen(
                label: label, url: URL(string: url) ?? URL(filePath: "/"), fallback: fallback.flatMap(URL.init(string:))
            )
        }
        private static let whatsApp = chatOpen("Open in WhatsApp", "whatsapp://send?phone=33600000000")
        private static let telegram = chatOpen("Open in Telegram", "tg://resolve?domain=lena_moreau")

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
                        VStack(spacing: Metrics.Spacing.xs / 2) {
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
                    // New, pinned, a group someone types in, his draft, muted with news, marked unread, a refused mark.
                    VStack(spacing: 0) {
                        ChatListRow(
                            faces: [ana], networks: ["whatsapp"], name: "Lena Moreau", time: "08:12",
                            preview: "See you at 6, I'll bring the keys and the bottle opener we forgot last time",
                            unread: 3, isPinned: true)
                        ChatListRow(
                            faces: [ana], networks: ["imessage"], name: "Lena Moreau", time: "07:40",
                            preview: "You: perfect", isPinned: true)
                        ChatListRow(
                            faces: group, networks: ["telegram"], name: "Climbing Sundays", time: "Tue",
                            preview: "Sara: Photo", typing: "Sara is typing")
                        ChatListRow(
                            faces: [ChatFace(Self.people[1])], networks: ["imessage", "whatsapp"], name: "Sara",
                            time: "Mon", preview: "You: thanks!", draft: "8 works for me")
                        ChatListRow(
                            faces: group, networks: ["whatsapp"], name: "Building 4B", time: "Sun",
                            preview: "Noor: the lift is fixed", previewMark: .photo, unread: 24, isMuted: true,
                            more: 18)
                        ChatListRow(
                            faces: [ana], networks: ["instagram"], name: "Lena Moreau", time: "1 Dec",
                            preview: "Voice message", previewMark: .wave, isMarkedUnread: true)
                        ChatListRow(
                            faces: [], networks: ["line"], name: "+66 81 234 5678", time: "30 Nov",
                            preview: "Missed call", failure: "Not archived: your computer isn't answering")
                    }
                },
                Sample("ChatPageHead", route: ("messaging", 3)) {
                    ForEach([false, true], id: \.self) { isTyping in
                        // As a chat page draws it: the head in the bar, its link under it, 24 pt above the messages.
                        NavigationStack {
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
                                    faces: isTyping ? [ana] : group,
                                    name: isTyping ? "Lena Moreau" : "Climbing Sundays",
                                    subline: isTyping ? "WhatsApp" : "Telegram · Lena, Sara and 3 more",
                                    networks: isTyping ? ["whatsapp", "imessage"] : ["telegram"],
                                    more: isTyping ? 0 : 3, isTyping: isTyping,
                                    open: isTyping ? Self.whatsApp : Self.telegram))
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
                        Face(name: ana.name, pictureID: ana.pictureID, size: Metrics.Chat.headFace)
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
                Sample("CallLine", route: ("messaging", 10)) {
                    VStack(spacing: Metrics.Spacing.s) {
                        CallLine(text: "Missed video call · 21:04", isMissed: true)
                        CallLine(text: "Missed call · 18:30", isMissed: true)
                        CallLine(text: "Call · 12 min")
                    }
                },
                Sample("DeletedLine", route: ("messaging", 11)) {
                    VStack(spacing: Metrics.Spacing.m) {
                        DeletedLine(text: "Never mind, found it", look: whatsapp, time: "20:41")
                        DeletedLine(text: "Wrong chat, sorry", isMine: true, look: whatsapp, time: "20:44")
                    }
                },
                Sample("DateSeparator", route: ("messaging", 12)) {
                    VStack(spacing: Metrics.Spacing.s) {
                        DateSeparator(day: "Today")
                        DateSeparator(day: "Tue 3 Dec")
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
                Sample("TranslationRow", route: ("messaging", 19)) {
                    TranslationRow(
                        from: "English", to: "Thai", isOn: .constant(true), going: .constant(["พรุ่งนี้เจอกันสิบโมงนะ"]),
                        look: whatsapp,
                        betterWording: {})
                    TranslationRow(
                        from: "English", to: "Thai", isOn: .constant(true), going: .constant(["เจอกันพรุ่งนี้"]),
                        backTranslations: ["See you tomorrow"], look: whatsapp, canBetterWord: false, betterWording: {})
                    TranslationRow(
                        from: "English", to: "Thai", isOn: .constant(true), going: .constant([]), isTranslating: true,
                        look: whatsapp
                    ) {}
                    TranslationRow(
                        from: "English", to: "Thai", isOn: .constant(true), going: .constant([]),
                        failure: "Thai isn’t downloaded on this iPhone. Send goes as you typed it.",
                        fixes: [("Download Thai", {})], betterWording: {})
                },
                Sample("SuggestionChips", route: ("messaging", 20)) {
                    SuggestionChips(
                        suggestions: [
                            ["Sounds good, see you at 10"], ["Can we make it 11?", "Traffic is bad"], ["Yes!"],
                        ]
                    ) { _ in }
                },
                Sample("NotSentBubble", route: ("messaging", 21)) {
                    NotSentBubble(
                        text: "On my way", outcome: .notSent(line: "Not sent: WhatsApp is signed out on your computer"),
                        look: whatsapp)
                    NotSentBubble(
                        text: "Running late", outcome: .notSent(line: "Not sent: Lena wrote since you started typing"),
                        look: whatsapp, isRetrying: true)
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
                        refusal: "Lena wrote since you opened this. Check and send again"
                    ) {}
                },
                Sample("FieldBar", route: ("messaging", 23)) {
                    FieldBar(kind: .replying(to: "Lena", quote: "Are you coming Sunday?")) {}
                    FieldBar(kind: .editingMessage(original: "See you at 10")) {}
                    FieldBar(kind: .editingDraft(title: "Reply to Sara about dinner")) {}
                    FieldBar(kind: .changingDraft(title: "Reply to Sara about dinner"), isBusy: true) {}
                },
                Sample("ChatListEmpty", route: ("messaging", 16)) {
                    ChatListEmpty(
                        title: "Connect your chats on your computer",
                        message: "WhatsApp, iMessage, Instagram and more show here once Life reads them")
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
                    // A run of theirs, then his: a quote, a link, "Edited", the ticks; then one hidden in Life, shown.
                    VStack(spacing: Metrics.Spacing.xs / 2) {
                        TextBubble(
                            text: "Are we still on for Sunday?", look: whatsapp, isLastOfRun: false, time: "20:58")
                        TextBubble(
                            text: "The route is on example.com/routes/north-face", look: whatsapp, time: "20:59",
                            isEdited: true)
                    }
                    VStack(spacing: Metrics.Spacing.xs / 2) {
                        TextBubble(
                            text: "Yes, 10 at the gym", look: whatsapp, isMine: true, isLastOfRun: false,
                            quote: MessageQuote(sender: "Lena Moreau", preview: "Are we still on for Sunday?"),
                            time: "21:02")
                        TextBubble(text: "Bring the rope", look: whatsapp, isMine: true, time: "21:02", delivery: .read)
                    }
                    TextBubble(text: "Sent", look: .of("telegram"), isMine: true, time: "21:03", delivery: .sent)
                    TextBubble(text: "Wrong chat", look: whatsapp, time: "21:04").hiddenInLife(isMine: false)
                },
                Sample("SenderName", route: ("messaging", 18)) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.xs / 2) {
                        ForEach(Array(["Lena Moreau", "Sara Okafor", "Tom Ruiz"].enumerated()), id: \.offset) {
                            tone, name in
                            SenderName(name: name, tone: tone)
                        }
                    }
                },
                Sample("NewMessagesPill", route: ("messaging", 19)) {
                    HStack(spacing: Metrics.Spacing.m) {
                        NewMessagesPill(count: 1) {}
                        NewMessagesPill(count: 3) {}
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
                                    isMine: false, time: "Today 21:04",
                                    acts: [
                                        .init(title: "Copy", mark: .copy),
                                        .init(
                                            title: "Delete for me", subtitle: "Only in Life", mark: .close,
                                            isDestructive: true),
                                    ],
                                    later: [.init(title: "Open in WhatsApp", mark: .open, isEnabled: false)],
                                    laterReason: "Comes with the next update",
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
                        faces: [ana], name: "Lena Moreau", subline: "WhatsApp", networks: ["whatsapp"],
                        networkTrouble: "WhatsApp is signed out on your computer",
                        marks: .init(isPinned: true, mute: "Until 21:04"),
                        person: .init(name: "Lena Moreau"), chatDefault: .quiet, personDefault: .quiet,
                        failure: .init(row: .notify, text: "Not saved: your computer didn’t confirm it"),
                        showsHidden: false)
                    VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                        let notice = OutOfReachNotice.of(isOffline: false)
                        let now = Date()
                        NoticeBlock(
                            title: notice.title,
                            message: notice.messagingLine(
                                since: Calendar.current.startOfDay(for: now).addingTimeInterval(9 * 3600 + 12 * 60),
                                now: now),
                            mark: notice.mark)
                        ChatInfoContent(
                            faces: group, more: 3, name: "Climbing Sundays", subline: "Telegram · 7 people",
                            networks: ["telegram"], marks: .init(isArchived: true, isUnread: true), isMarkable: false,
                            offWhy: notice.messagingWords, showsHidden: true)
                    }
                    ChatInfoContent(
                        faces: [ana], name: "Lena Moreau", subline: "WhatsApp and iMessage",
                        networks: ["whatsapp", "imessage"], showsHidden: false)
                },
                Sample("ChatSearchRow", route: ("messaging", 22)) {
                    // A chat named like the words, then messages holding them: a 1:1's, his own, a group's.
                    VStack(spacing: 0) {
                        ChatSearchRow(faces: [ana], network: "whatsapp", name: "Lena Moreau")
                        ChatSearchRow(
                            faces: [ana], network: "whatsapp", name: "Lena Moreau", time: "08:12",
                            snippet: ChatSnippet.runsOf("…see you at \u{2}dinner\u{3} at 8, I'll bring the keys"))
                        ChatSearchRow(
                            faces: [ana], network: "imessage", name: "Lena Moreau", time: "Tue", sender: "You",
                            snippet: ChatSnippet.runsOf("\u{2}Dinner\u{3} on friday?"))
                        ChatSearchRow(
                            faces: group, network: "telegram", name: "Climbing Sundays", time: "3 Dec",
                            sender: "Sara", snippet: ChatSnippet.runsOf("who's in for \u{2}dinner\u{3} after the climb")
                        )
                    }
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
                    // Life chosen with a few unread chats; Messaging chosen past 99.
                    CompactTabBar(selection: .constant(.life), unreadChats: 3)
                    CompactTabBar(selection: .constant(.messaging), unreadChats: 120)
                },
                Sample("CompactTabs", route: ("messaging", 25)) {
                    // The bar as the tab view draws it, on a door of its own so a tap never switches the app's tab.
                    CompactTabs().environment(OutsideThreadDoor()).environment(\.areCompactTabsShown, true)
                },
                Sample("CompactTabsSlot", route: ("messaging", 26)) {
                    // The room a tab keeps under its field, outlined: shown, then gone while the keyboard is up.
                    ForEach([true, false], id: \.self) { isShown in
                        CompactTabsSlot().environment(\.areCompactTabsShown, isShown)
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
                Sample("DeliveryTicks", route: ("messaging", 28)) {
                    HStack(spacing: Metrics.Spacing.l) {
                        DeliveryTicks(delivery: .sent)
                        DeliveryTicks(delivery: .delivered)
                        DeliveryTicks(delivery: .read)
                    }
                },
                Sample("DraftBubbleRows", route: ("messaging", 29)) {
                    // A hand edit of a two-message draft, then the same while another answer runs.
                    DraftBubbleRows(rows: .constant(["Got it", "I'll sign tonight"]))
                    DraftBubbleRows(rows: .constant(["Got it", "I'll sign tonight"]), isBusy: true)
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
            return (try? Data(contentsOf: url)) ?? Data()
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
        @State private var selection: Set<String> = []

        var body: some View {
            PlatformFilterBar(
                networks: [("whatsapp", 4), ("imessage", 0), ("telegram", 12), ("instagram", 1)], selection: $selection)
        }
    }
#endif
