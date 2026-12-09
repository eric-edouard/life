import LifeConnector
import LifeUI
import SwiftUI

// A chat page's message of words and what rides on it (§10.4): a group sender's name over a run, the message it
// replies to, its links in indigo, and its foot (the time, "Edited", his ticks). Plain values in; the chat page maps
// `ChatMessage` onto them.

/// The message one replies to, as its quote shows it: who wrote it and one line of it ("Deleted" once gone). A tap jumps
/// to it.
struct MessageQuote {
    let sender: String?
    let preview: String
    var jump: () -> Void = {}
}

/// One message of words in its network's bubble: the quote it replies to, then its words with their links in `ai`, and at their last line's foot the time,
/// "Edited" (a tap lists the versions) and, on his, how far it went: one tick sent, two delivered, two in `ai` read. The
/// foot shows on a run's last bubble, and on any edited one.
struct TextBubble: View {
    let text: String
    let look: ChatLook
    var isMine = false
    var isLastOfRun = true
    var quote: MessageQuote?
    /// "21:04".
    let time: String
    var delivery: ChatMessage.Delivery?
    var isEdited = false
    var openVersions: () -> Void = {}

    private var tone: BubbleTone { isMine ? .sent : .theirs }

    var body: some View {
        MessageBubble(tone: tone, look: look, isLastOfRun: isLastOfRun) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    if let quote { quoteView(quote) }
                    if isLastOfRun || isEdited {
                        // The foot after the last line's words, wrapping under them when the line is full.
                        ViewThatFits(in: .horizontal) {
                            HStack(alignment: .lastTextBaseline, spacing: Metrics.Spacing.s) { words; foot }
                            VStack(alignment: .trailing, spacing: Metrics.Spacing.xs / 2) {
                                words.frame(maxWidth: .infinity, alignment: .leading)
                                foot
                            }
                        }
                    } else {
                        words
                    }
                }
        }
        .font(.body15)
        .messageSide(isMine: isMine)
    }

    private var words: some View {
        Text(Self.linked(text, in: Palette.ai)).tint(Palette.ai).textSelection(.disabled)
    }

    private var foot: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            if isEdited {
                Button("Edited", action: openVersions).buttonStyle(.plain)
                    .accessibilityHint("Shows every version")
            }
            if isLastOfRun { Text(time).monospacedDigit() }
            if isLastOfRun, let delivery { ticks(delivery) }
        }
        .font(.meta)
        .foregroundStyle(look.ink(tone).opacity(Metrics.Opacity.dim * 1.4))
        .fixedSize()
    }

    /// One tick sent, two delivered, two in `ai` once read.
    @ViewBuilder private func ticks(_ delivery: ChatMessage.Delivery) -> some View {
        let isRead = delivery == .read
        HStack(spacing: -Metrics.Spacing.xs * 1.5) {
            Glyph(.tick, size: Metrics.Chat.badge * 0.75)
            if delivery == .delivered || isRead { Glyph(.tick, size: Metrics.Chat.badge * 0.75) }
        }
        .foregroundStyle(isRead ? AnyShapeStyle(Palette.ai) : AnyShapeStyle(.foreground))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isRead ? "Read" : delivery == .delivered ? "Delivered" : "Sent")
    }

    private func quoteView(_ quote: MessageQuote) -> some View {
        Button(action: quote.jump) {
            VStack(alignment: .leading, spacing: 0) {
                if let sender = quote.sender { Text(sender).font(.heading).foregroundStyle(isMine ? look.bar : Palette.ai) }
                Text(quote.preview).font(.line).lineLimit(1).opacity(Metrics.Opacity.dim * 1.6)
            }
            .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.xs)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(look.quoteTint, in: .rect(cornerRadius: Metrics.Radius.control))
            .overlay(alignment: .leading) {
                if look.hasQuoteBar { (isMine ? look.bar : look.accent).frame(width: Metrics.Spacing.xs - 1) }
            }
            .clipShape(.rect(cornerRadius: Metrics.Radius.control))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Reply to \(quote.sender ?? "a message"): \(quote.preview)")
        .accessibilityHint("Shows the message")
    }

    /// The words with every link the system finds made a link, in `colour`.
    static func linked(_ text: String, in colour: Color) -> AttributedString {
        var words = AttributedString(text)
        guard let detector = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else {
            return words
        }
        for match in detector.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let url = match.url, let range = Range(match.range, in: text),
                let start = AttributedString.Index(range.lowerBound, within: words),
                let end = AttributedString.Index(range.upperBound, within: words)
            else { continue }
            words[start..<end].link = url
            words[start..<end].foregroundColor = colour
        }
        return words
    }
}

/// A group sender's name over the first bubble of their run, in their colour (`ChatRuns.Place.senderTone`).
struct SenderName: View {
    let name: String
    let tone: Int

    var body: some View {
        Text(name).font(.heading).foregroundStyle(ChatLook.senders[tone % ChatLook.senders.count])
            .lineLimit(1).padding(.horizontal, Metrics.Spacing.s)
    }
}

extension View {
    /// A message he deleted for himself, drawn while "Show hidden messages" is on: dimmed, under "Hidden in Life".
    func hiddenInLife(isMine: Bool) -> some View {
        VStack(alignment: isMine ? .trailing : .leading, spacing: Metrics.Spacing.xs / 2) {
            Text("Hidden in Life").font(.metaStrong).foregroundStyle(Palette.muted)
                .padding(.horizontal, Metrics.Spacing.s)
            self.opacity(Metrics.Opacity.dim)
        }
        .frame(maxWidth: .infinity, alignment: isMine ? .trailing : .leading)
        .accessibilityElement(children: .combine)
        .accessibilityHint("Hidden in Life")
    }
}

/// "3 new" on a chat page while he reads above its newest messages (23 Nov pick): a glass capsule over the page's foot,
/// its tap going down to the newest. The page's one overlay.
struct NewMessagesPill: View {
    let count: Int
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Metrics.Spacing.xs) {
                Text("\(count) new").font(.lineStrong).monospacedDigit().contentTransition(.numericText())
                Glyph(.fold, size: Metrics.Chat.badge * 0.75).rotationEffect(.degrees(180))
            }
            .foregroundStyle(Palette.fg)
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(minHeight: Metrics.chip)
            .glassEffect(.regular.interactive(), in: .capsule)
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(count == 1 ? "1 new message" : "\(count) new messages")
        .accessibilityHint("Goes to the newest")
    }
}

extension View {
    /// Swipe a message right to reply to it: it follows the finger, the reply arrow shows behind it, and a release past
    /// `Metrics.tapTarget` replies; it springs home either way. Nil `reply` (before Messaging sends, D): the gesture is off.
    func swipeToReply(_ reply: (() -> Void)?) -> some View { modifier(SwipeToReply(reply: reply)) }
}

private struct SwipeToReply: ViewModifier {
    let reply: (() -> Void)?
    @State private var pull: CGFloat = 0

    private var isArmed: Bool { pull >= Metrics.tapTarget }

    func body(content: Content) -> some View {
        content
            .offset(x: pull)
            .background(alignment: .leading) {
                if pull > 0 {
                    Glyph(.undo, size: Metrics.Chat.badge).foregroundStyle(Palette.muted)
                        .opacity(pull / Metrics.tapTarget).scaleEffect(isArmed ? 1 : 0.7)
                        .accessibilityHidden(true)
                }
            }
            .simultaneousGesture(
                DragGesture(minimumDistance: Metrics.Spacing.l)
                    .onChanged { drag in
                        guard abs(drag.translation.width) > abs(drag.translation.height) else { return }
                        Motion.animate(Motion.thumbFollows) {
                            pull = min(max(drag.translation.width, 0), Metrics.tapTarget * 1.3)
                        }
                    }
                    .onEnded { _ in
                        if isArmed { reply?() }
                        Motion.animate(Motion.thumbHome) { pull = 0 }
                    },
                isEnabled: reply != nil
            )
            .sensoryFeedback(.impact(weight: .light), trigger: isArmed) { _, armed in armed }
    }
}

/// One entry of a lifted message's menu: what it says, its mark, and what it does.
struct MessageFocusAct: Identifiable {
    let title: String
    /// A quiet second line ("Only in Life").
    var subtitle: String?
    /// Its mark, where Life draws one that fits; the column stays either way.
    var mark: Glyph.Mark?
    var isDestructive = false
    var isEnabled = true
    var run: () -> Void = {}
    var id: String { title }
}

/// A message his long press lifted: its bubble drawn again where it was (`frame`, in the page's own space), what its
/// menu offers, and the acts that come with Messaging's sends (D), shown off under `laterReason`.
struct FocusedMessage {
    let id: MessageRef
    let frame: CGRect
    let isMine: Bool
    /// The menu's header: "Today 21:04".
    let time: String
    let acts: [MessageFocusAct]
    var later: [MessageFocusAct] = []
    var laterReason = ""
    let bubble: AnyView
}

/// A long-pressed message (owner's ruling, 9 Dec): the page dims and blurs, the bubble lifts in place, the reaction bar's
/// slot floats just above it (D plugs its `ReactionBar` in), and the glass menu sits just under it with the time as its
/// header, the pair rising together when the bubble sits too low for the menu. A tap anywhere else, or VoiceOver's
/// escape, puts it back.
struct MessageFocus<Bar: View>: View {
    let message: FocusedMessage
    let close: () -> Void
    @ViewBuilder var bar: Bar
    @State private var isLifted = false
    @State private var menuHeight: CGFloat = 0

    init(_ message: FocusedMessage, close: @escaping () -> Void, @ViewBuilder bar: () -> Bar = { EmptyView() }) {
        (self.message, self.close) = (message, close)
        self.bar = bar()
    }

    var body: some View {
        GeometryReader { space in
            let frame = message.frame
            let gap = Metrics.Spacing.s
            // Under the bubble where it fits; else bubble and menu rise together, never above the page's top.
            let top = max(min(frame.minY, space.size.height - gap - menuHeight - frame.height - gap), gap)
            ZStack(alignment: .topLeading) {
                Button(action: close) { Rectangle().fill(.clear).contentShape(.rect) }
                    .buttonStyle(.plain)
                    .background(.ultraThinMaterial.opacity(isLifted ? 1 : 0), ignoresSafeAreaEdges: .all)
                    .background(Palette.bg.opacity(isLifted ? Metrics.Opacity.dim : 0), ignoresSafeAreaEdges: .all)
                    .accessibilityLabel("Close")
                // The bubble where it was, the menu under it on its side, as wide as the wider of the two.
                let width = max(frame.width, Metrics.Chat.focusMenu)
                GlassEffectContainer {
                    VStack(alignment: message.isMine ? .trailing : .leading, spacing: gap) {
                        message.bubble
                            .frame(width: frame.width, height: frame.height)
                            .scaleEffect(isLifted ? 1.03 : 1, anchor: message.isMine ? .trailing : .leading)
                            .shadow(
                                color: .black.opacity(isLifted ? 0.18 : 0), radius: Metrics.Spacing.l,
                                y: Metrics.Spacing.xs
                            )
                            .overlay(alignment: message.isMine ? .topTrailing : .topLeading) {
                                bar.alignmentGuide(.top) { $0[.bottom] + gap }
                            }
                        if isLifted {
                            menu.transition(
                                .scale(0.4, anchor: message.isMine ? .topTrailing : .topLeading).combined(with: .opacity))
                        }
                    }
                    .frame(width: width, alignment: message.isMine ? .trailing : .leading)
                    .offset(
                        x: message.isMine ? frame.maxX - width : frame.minX, y: isLifted ? top : frame.minY)
                }
            }
        }
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape, close)
        .sensoryFeedback(.impact(weight: .medium), trigger: isLifted) { _, lifted in lifted }
        .onAppear { Motion.animate(Motion.rise) { isLifted = true } }
    }

    private var menu: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(message.time).font(.meta).foregroundStyle(Palette.muted)
                .padding(.horizontal, Metrics.Spacing.l).padding(.top, Metrics.Spacing.m)
                .padding(.bottom, Metrics.Spacing.xs)
                .accessibilityAddTraits(.isHeader)
            ForEach(message.acts) { row($0) }
            if !message.later.isEmpty {
                Divider().padding(.vertical, Metrics.Spacing.xs)
                Text(message.laterReason).font(.meta).foregroundStyle(Palette.muted)
                    .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.xs)
                ForEach(message.later) { row($0) }
            }
        }
        .padding(.bottom, Metrics.Spacing.s)
        .frame(width: Metrics.Chat.focusMenu)
        .glassEffect(.regular, in: .rect(cornerRadius: Metrics.Radius.sheet))
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { menuHeight = $0 }
    }

    private func row(_ act: MessageFocusAct) -> some View {
        Button {
            close()
            act.run()
        } label: {
            HStack(spacing: Metrics.Spacing.m) {
                Group { if let mark = act.mark { Glyph(mark, size: Metrics.Chat.badge * 1.25) } }
                    .frame(width: Metrics.Chat.badge * 1.5)
                VStack(alignment: .leading, spacing: 0) {
                    Text(act.title).font(.line)
                    if let subtitle = act.subtitle { Text(subtitle).font(.meta).foregroundStyle(Palette.muted) }
                }
                Spacer(minLength: 0)
            }
            .foregroundStyle(act.isDestructive ? Palette.flag : Palette.fg)
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(minHeight: Metrics.tapTarget)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!act.isEnabled)
        .opacity(act.isEnabled ? 1 : Metrics.Opacity.dim)
    }
}
