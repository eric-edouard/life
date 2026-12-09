import LifeConnector
import LifeUI
import SwiftUI
import UIKit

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

/// One message of words in its network's bubble: the photo or video it captions (inside the bubble, as the network
/// draws it), the quote it replies to, then its words with their links in `ai`, and at their last line's foot the time,
/// "Edited" (a tap lists the versions) and, on his, how far it went: one tick sent, two delivered, two in `ai` read. Every
/// bubble has its foot, as each network's app draws it.
struct TextBubble<Media: View>: View {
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
    /// The photo or video it captions, drawn edge to edge in the bubble but for a thin rim of its fill.
    @ViewBuilder var media: Media

    private var tone: BubbleTone { isMine ? .sent : .theirs }
    /// The rim the media keeps inside the bubble's padding (11 by 7), as WhatsApp draws it.
    private static var rim: CGFloat { 3 }

    var body: some View {
        MessageBubble(tone: tone, look: look, isLastOfRun: isLastOfRun) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                media
                    .clipShape(.rect(cornerRadius: look.radius - Self.rim))
                    .padding(.horizontal, Self.rim - 11).padding(.top, Self.rim - 7)
                if let quote { quoteView(quote) }
                // The foot after the last line's words, wrapping under them when the line is full.
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .lastTextBaseline, spacing: Metrics.Spacing.s) {
                        words; foot
                    }
                    VStack(alignment: .trailing, spacing: Metrics.Spacing.xs / 2) {
                        words.frame(maxWidth: .infinity, alignment: .leading)
                        foot
                    }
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
            Text(time).monospacedDigit()
            if let delivery { DeliveryTicks(delivery: delivery) }
        }
        .font(.meta)
        .foregroundStyle(look.ink(tone).opacity(Metrics.Opacity.dim * 1.4))
        .fixedSize()
    }

    private func quoteView(_ quote: MessageQuote) -> some View {
        Button(action: quote.jump) {
            VStack(alignment: .leading, spacing: 0) {
                if let sender = quote.sender { Text(sender).font(.heading) }
                Text(quote.preview).font(.line).lineLimit(1).opacity(Metrics.Opacity.dim * 1.6)
            }
            .foregroundStyle(look.ink(tone))
            .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.xs)
            .padding(.leading, Metrics.Spacing.xs - 1)
            .frame(maxWidth: .infinity, alignment: .leading)
            // One quiet quote (the card rule): a neutral shade of the bubble's ink, a muted bar at its left.
            .background(
                look.ink(tone).opacity(Metrics.Opacity.wash / 2), in: .rect(cornerRadius: Metrics.Radius.control)
            )
            .overlay(alignment: .leading) {
                look.ink(tone).opacity(Metrics.Opacity.dim).frame(width: Metrics.Spacing.xs - 1)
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

extension TextBubble where Media == EmptyView {
    init(
        text: String, look: ChatLook, isMine: Bool = false, isLastOfRun: Bool = true, quote: MessageQuote? = nil,
        time: String, delivery: ChatMessage.Delivery? = nil, isEdited: Bool = false,
        openVersions: @escaping () -> Void = {}
    ) {
        self.init(
            text: text, look: look, isMine: isMine, isLastOfRun: isLastOfRun, quote: quote, time: time,
            delivery: delivery, isEdited: isEdited, openVersions: openVersions
        ) { EmptyView() }
    }
}

/// How far his message went, at its foot: one tick sent, two delivered, two in `ai` once read.
struct DeliveryTicks: View {
    let delivery: ChatMessage.Delivery

    var body: some View {
        let isRead = delivery == .read
        HStack(spacing: -Metrics.Spacing.xs * 1.5) {
            Glyph(.tick, size: Metrics.Chat.badge * 0.75)
            if delivery == .delivered || isRead { Glyph(.tick, size: Metrics.Chat.badge * 0.75) }
        }
        .foregroundStyle(isRead ? AnyShapeStyle(Palette.ai) : AnyShapeStyle(.foreground))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isRead ? "Read" : delivery == .delivered ? "Delivered" : "Sent")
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

extension View {
    /// A bubble that swipes right to reply (§10.5): it follows the thumb, the reply mark fills in behind it, and at 60 pt
    /// a light tap says letting go replies. Where the chat takes no replies (`reply` nil) it only gives, 12 pt at most,
    /// and springs home. Only a rightward pan starts it, so the page still scrolls; once it starts, the touch is the
    /// swipe's alone: a tap under it (a photo, a quote) never fires too.
    func swipeToReply(_ reply: (() -> Void)?) -> some View { modifier(SwipeToReply(reply: reply)) }
}

private struct SwipeToReply: ViewModifier {
    let reply: (() -> Void)?
    @State private var pull: CGFloat = 0

    private static let armsAt: CGFloat = 60
    private static let givesAt: CGFloat = 12
    private var isArmed: Bool { reply != nil && pull >= Self.armsAt }

    func body(content: Content) -> some View {
        content
            .offset(x: pull)
            .background(alignment: .leading) {
                if reply != nil, pull > 0 {
                    Glyph(.reply, size: Metrics.Chat.badge).foregroundStyle(Palette.muted)
                        .opacity(pull / Self.armsAt).scaleEffect(isArmed ? 1 : 0.7)
                        .accessibilityHidden(true)
                }
            }
            .gesture(
                RightwardPan { x in
                    Motion.animate(Motion.thumbFollows) {
                        pull = reply == nil ? Self.rubberBand(x, limit: Self.givesAt) : min(x, Self.armsAt * 1.3)
                    }
                } ended: {
                    if isArmed { reply?() }
                    Motion.animate(Motion.thumbHome) { pull = 0 }
                }
            )
            .sensoryFeedback(.impact(weight: .light), trigger: isArmed) { _, armed in armed }
    }

    /// UIScrollView's rubber band: the further pulled, the less it gives, never past `limit`.
    private static func rubberBand(_ x: CGFloat, limit: CGFloat) -> CGFloat {
        limit * (1 - 1 / (x * 0.55 / limit + 1))
    }
}

/// A pan that begins only when the finger moves right more than up or down: a vertical one fails at once, so the page's
/// scroll takes it, and the scroll waits for this one to fail first. Once it begins, it cancels the touch for every tap
/// under it (UIKit's `cancelsTouchesInView`).
private struct RightwardPan: UIGestureRecognizerRepresentable {
    let changed: (CGFloat) -> Void
    let ended: () -> Void

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        return pan
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        switch pan.state {
        case .changed: changed(max(pan.translation(in: nil).x, 0))
        case .ended, .cancelled, .failed: ended()
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: nil)
            return velocity.x > abs(velocity.y)
        }

        /// The page's scroll waits for this pan to fail, so a sideways swipe never also scrolls.
        func gestureRecognizer(
            _ recognizer: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
        ) -> Bool {
            other.view is UIScrollView
        }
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
/// menu offers, and the acts that come with a later update, shown off under `laterReason`.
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
    /// Over the bubble: the reaction bar, where its chat takes reactions.
    var bar = AnyView(EmptyView())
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
            // A bubble too tall to leave the menu its room (a photo with its words) lifts scaled down to fit, so the
            // menu never runs off the screen's foot.
            let room = space.size.height - menuHeight - 3 * gap
            let fit = isLifted ? min(1, max(room, 0) / max(frame.height, 1)) : 1
            let shown = frame.height * fit
            // Under the bubble where it fits; else bubble and menu rise together, never above the page's top.
            let top = max(min(frame.minY, space.size.height - gap - menuHeight - shown - gap), gap)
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
                            .scaleEffect(
                                (isLifted ? 1.03 : 1) * fit, anchor: message.isMine ? .topTrailing : .topLeading
                            )
                            .frame(width: frame.width, height: shown, alignment: .top)
                            .shadow(
                                color: .black.opacity(isLifted ? 0.18 : 0), radius: Metrics.Spacing.l,
                                y: Metrics.Spacing.xs
                            )
                            .allowsHitTesting(false)  // a drawing of it: its links, swipe and press stay on the page's
                            .overlay(alignment: message.isMine ? .topTrailing : .topLeading) {
                                bar.alignmentGuide(.top) { $0[.bottom] + gap }
                            }
                        if isLifted {
                            menu.transition(
                                .scale(0.4, anchor: message.isMine ? .topTrailing : .topLeading).combined(
                                    with: .opacity))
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
                ForEach(explainedLater) { row($0) }
            }
        }
        .padding(.bottom, Metrics.Spacing.s)
        .frame(width: Metrics.Chat.focusMenu)
        .glassEffect(.regular, in: .rect(cornerRadius: Metrics.Radius.sheet))
        .onGeometryChange(for: CGFloat.self) {
            $0.size.height
        } action: {
            menuHeight = $0
        }
    }

    /// The later acts, `laterReason` once as the last one's second line, so it reads as theirs.
    private var explainedLater: [MessageFocusAct] {
        message.later.enumerated().map { i, act in
            var act = act
            if i == message.later.count - 1 { act.subtitle = message.laterReason }
            return act
        }
    }

    private func row(_ act: MessageFocusAct) -> some View {
        Button {
            // The act first: a confirmation it opens shows at once, not after the menu's closing animation.
            act.run()
            close()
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
