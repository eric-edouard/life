import LifeWire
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

extension TextBubble where Media == EmptyView {
    init(
        text: String, look: ChatLook, isMine: Bool = false, isFirstOfRun: Bool = true, isLastOfRun: Bool = true,
        quote: MessageQuote? = nil, time: String, delivery: ChatMessage.Delivery? = nil, isEdited: Bool = false,
        openVersions: @escaping () -> Void = {}
    ) {
        self.init(
            text: text, look: look, isMine: isMine, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun, quote: quote,
            time: time, delivery: delivery, isEdited: isEdited, openVersions: openVersions
        ) { EmptyView() }
    }
}

/// How far his message went, at its foot: one tick sent, two delivered, two in `ai` once read.

/// A group sender's name over the first bubble of their run, in their colour (`ChatRuns.Place.senderTone`).

extension View {
    /// A message he deleted for himself, drawn while "Show hidden messages" is on: dimmed, under "Hidden in Life".
    func hiddenInLife(isMine: Bool) -> some View {
        VStack(alignment: isMine ? .trailing : .leading, spacing: Metrics.Spacing.xs / 2) {
            Text(PhoneCopy.hiddenInLife).font(.metaStrong).foregroundStyle(Palette.muted)
                .padding(.horizontal, Metrics.Spacing.s)
            self.opacity(Metrics.Opacity.dim)
        }
        .frame(maxWidth: .infinity, alignment: isMine ? .trailing : .leading)
        .accessibilityElement(children: .combine)
        .accessibilityHint(PhoneCopy.hiddenInLife)
    }
}

extension View {
    /// A bubble that swipes right to reply (§10.5): it follows the thumb, the reply mark fills in behind it, and at 60 pt
    /// a light tap says letting go replies. Where the chat takes no replies (`reply` nil) it only gives, 12 pt at most,
    /// and springs home. Only a rightward pan starts it, so the page still scrolls; once it starts, the touch is the
    /// swipe's alone: a tap under it (a photo, a quote) never fires too.
    func swipeToReply(_ reply: (() -> Void)?) -> some View { modifier(SwipeToReply(reply: reply)) }
}

/// A pan that begins only when the finger moves right more than up or down: a vertical one fails at once, so the page's
/// scroll takes it, and the scroll waits for this one to fail first. Once it begins, it cancels the touch for every tap
/// under it (UIKit's `cancelsTouchesInView`).
struct RightwardPan: UIGestureRecognizerRepresentable {
    let changed: (CGFloat) -> Void
    let ended: () -> Void

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        return pan
    }

    func makeCoordinator(converter _: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context _: Context) {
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
            _: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
        ) -> Bool {
            other.view is UIScrollView
        }
    }
}

/// "3 new" on a chat page while he reads above its newest messages (23 Nov pick): a glass capsule over the page's foot,
/// its tap going down to the newest. The page's one overlay.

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
/// menu offers.
struct FocusedMessage {
    let id: MessageRef
    let frame: CGRect
    let isMine: Bool
    /// The menu's header: "Today 21:04".
    let time: String
    let acts: [MessageFocusAct]
    let bubble: AnyView
    /// Over the bubble: the reaction bar, where its chat takes reactions.
    var bar = AnyView(EmptyView())
}

/// A long-pressed message (owner's ruling, 9 Dec): the page dims and blurs, the bubble lifts in place, the reaction bar's
/// slot floats just above it (D plugs its `ReactionBar` in), and the glass menu sits just under it with the time as its
/// header, the pair rising together when the bubble sits too low for the menu. A tap anywhere else, or VoiceOver's
/// escape, puts it back.
