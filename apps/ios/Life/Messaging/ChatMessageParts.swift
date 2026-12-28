import LifeWire
import LifeUI
import SwiftUI
import UIKit

// A chat page's message of words and what rides on it (§10.4): a group sender's name over a run, the message it
// replies to, its links in indigo, and the caption under it ("Edited", how far it went). Plain values in; the chat page
// maps `ChatMessage` onto them.

/// The message one replies to, as its quote shows it: who wrote it and one line of it ("Deleted" once gone). A tap jumps
/// to it.
struct MessageQuote {
    let sender: String?
    let preview: String
    var jump: () -> Void = {}
}

extension TextBubble where Media == EmptyView {
    init(
        text: String, look: ChatLook, isMine: Bool = false, isFirstOfRun: Bool = true, isLastOfRun: Bool = true,
        quote: MessageQuote? = nil
    ) {
        self.init(
            text: text, look: look, isMine: isMine, isFirstOfRun: isFirstOfRun, isLastOfRun: isLastOfRun, quote: quote
        ) { EmptyView() }
    }
}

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
    /// A bubble that swipes left (right-to-left) to reply (§10.5): it follows the thumb, the reply mark enters and
    /// exits smoothly right beside the bubble's trailing edge, and at 60 pt a light tap says letting go replies. Where
    /// the chat takes no replies (`reply` nil) it only gives, 12 pt at most, and springs home. Only a leftward pan
    /// starts it, so vertical scroll and left-to-right swipe-back both pass through untouched; once it starts, the
    /// touch is the swipe's alone: a tap under it (a photo, a quote) never fires too.
    func swipeToReply(isMine: Bool, _ reply: (() -> Void)?) -> some View {
        modifier(SwipeToReply(isMine: isMine, reply: reply))
    }
}

/// A pan that begins only when the finger moves left (right-to-left) more than up or down: vertical scrolls and
/// left-to-right swipe-back fail it at once, so they pass through untouched, while the scroll waits for this one to
/// fail first. Once it begins, it cancels the touch for every tap under it (UIKit's `cancelsTouchesInView`).
struct LeftwardPan: UIGestureRecognizerRepresentable {
    let changed: (CGFloat) -> Void
    let ended: (Bool) -> Void

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        return pan
    }

    func makeCoordinator(converter _: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context _: Context) {
        switch pan.state {
        case .changed: changed(max(-pan.translation(in: nil).x, 0))
        case .ended: ended(true)
        case .cancelled, .failed: ended(false)
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: nil)
            return velocity.x < -abs(velocity.y)
        }

        /// The page's scroll waits for this pan to fail, so a sideways swipe never also scrolls.
        func gestureRecognizer(
            _: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer
        ) -> Bool {
            other.view is UIScrollView
        }
    }
}

/// One entry of a lifted message's menu: what it says, its mark, and what it does.
struct MessageFocusAct: Identifiable {
    let title: String
    /// One of the acts he uses most: a tile at the menu's top.
    var isTile = false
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
    /// When it was sent, and on his how far it went: "Today 21:04 · Read".
    let when: String
    let acts: [MessageFocusAct]
    let bubble: AnyView
    /// Over the bubble: the reaction bar, where its chat takes reactions.
    var bar = AnyView(EmptyView())
}
