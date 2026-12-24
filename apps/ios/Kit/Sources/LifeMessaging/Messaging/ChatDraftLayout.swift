import Foundation
import LifeWire

/// Pure scroll-foot offset math for `ChatPage` (`ScrollPlace.moveToFoot`), keeping the drafting bubble and
/// messages tight above the composer with keyboard shown or hidden without letting a stale UIKit keyboard inset
/// leave empty bottom space.
public enum ChatFootOffset {
    /// Returns the `contentOffset.y` delta needed to seat the foot directly over `swiftUIBottomInset`, or `nil`
    /// when already within 1 pt.
    public static func delta(
        contentHeight: Double,
        boundsHeight: Double,
        topInset: Double,
        swiftUIBottomInset: Double,
        uiKitBottomInset: Double,
        windowBottomSafeArea: Double,
        contentOffsetY: Double
    ) -> Double? {
        let visibleHeight = boundsHeight - topInset - swiftUIBottomInset
        let isShort = contentHeight < visibleHeight
        let extraInset = uiKitBottomInset - swiftUIBottomInset
        // On a genuinely short chat with the keyboard down, UIKit's inset may include the home-indicator strip
        // that SwiftUI's contentInsets omits. Any larger excess is a lagging keyboard inset after dismissal.
        let isStaleKeyboardInset = extraInset > windowBottomSafeArea + 1
        let room = (isShort && !isStaleKeyboardInset) ? max(swiftUIBottomInset, uiKitBottomInset) : swiftUIBottomInset
        let off = contentHeight - (contentOffsetY + boundsHeight - room)
        return abs(off) >= 1 ? off : nil
    }
}

/// Focus-preservation rule when a draft edit ends in `ChatComposer`.
public enum ChatDraftDeletionFocus {
    /// Preserves keyboard focus when the owner discards a draft they were actively editing, without forcing the
    /// keyboard open when it was hidden or when an edit closes normally.
    public static func shouldKeepFocus(wasFocused: Bool, isDiscarded: Bool) -> Bool {
        wasFocused && isDiscarded
    }
}

/// Send-request arrival reveal and jump-pill decision for `ChatPage`.
public struct ChatDraftReveal: Equatable, Sendable {
    /// What waits below the viewport on a chat page (`NewMessagesPill.Waiting`).
    public enum WaitingKind: Equatable, Sendable {
        case messages(Int)
        case reaction(String)
        case draft
        case nothing
    }

    /// True while a send-request arrival still needs to reveal its waiting draft once it lays out.
    public private(set) var isPending: Bool

    public init(revealsDraft: Bool) {
        self.isPending = revealsDraft
    }

    /// The owner started scrolling manually: never override their reading position.
    public mutating func noteUserScroll() {
        isPending = false
    }

    /// Returns `true` when the page should trigger the chat's existing foot jump (`page.goToFoot()`) to reveal
    /// the waiting draft on send-request arrival, including after delayed draft loads or late layout.
    public mutating func shouldJumpToDraft(
        hasDraft: Bool,
        showsSends: Bool,
        isAtFoot: Bool,
        hasScrolled: Bool,
        isUserScrolling: Bool,
        isFocusedOnMessage: Bool
    ) -> Bool {
        if hasScrolled || isUserScrolling {
            isPending = false
            return false
        }
        guard isPending, hasDraft, !isFocusedOnMessage else { return false }
        if showsSends && isAtFoot {
            isPending = false
            return false
        }
        return true
    }

    /// Decides what the existing chat jump pill shows. A waiting draft out of sight surfaces `.draft` even when
    /// `isAtNewest` has not flipped (e.g. late layout or delayed draft below the fold), without flashing while
    /// already visible at the foot or mid-jump.
    public static func waitingPill(
        newMessagesCount: Int,
        reactionKey: String?,
        hasDraft: Bool,
        showsSends: Bool,
        isAtFoot: Bool,
        isAtNewest: Bool,
        isHeadedToFoot: Bool,
        isFarUp: Bool
    ) -> WaitingKind? {
        if newMessagesCount > 0 { return .messages(newMessagesCount) }
        if let reactionKey { return .reaction(reactionKey) }
        if hasDraft, !showsSends, !isHeadedToFoot, !isAtNewest || !isAtFoot { return .draft }
        guard !isAtNewest else { return nil }
        return isFarUp ? .nothing : nil
    }
}

/// Pure scroll-anchoring rules for `ChatPage` (`N5`): preserve the visible message by message identity through
/// pagination, media loading, keyboard changes, and incoming messages, while following new content only at bottom.
public enum ChatScrollAnchor {
    /// The topmost visible message and its distance from the viewport's top edge (`minY - visibleTop`).
    public struct Anchor: Equatable, Sendable {
        public let id: MessageRef
        public let offsetInViewport: Double

        public init(id: MessageRef, offsetInViewport: Double) {
            self.id = id
            self.offsetInViewport = offsetInViewport
        }
    }

    /// Captures the topmost message intersecting or below `visibleTop` so later layout shifts above it can be
    /// compensated without moving what the owner is reading.
    public static func capture(
        frames: [(id: MessageRef, minY: Double, maxY: Double)],
        visibleTop: Double
    ) -> Anchor? {
        guard let top = frames.filter({ $0.maxY > visibleTop }).min(by: { $0.minY < $1.minY }) else { return nil }
        return Anchor(id: top.id, offsetInViewport: top.minY - visibleTop)
    }

    /// Returns the `contentOffset.y` delta required to restore `anchor` to its previous viewport position, or `nil`
    /// when already within 0.5 pt.
    public static func compensationDelta(
        anchor: Anchor,
        currentMinY: Double,
        visibleTop: Double
    ) -> Double? {
        let delta = (currentMinY - anchor.offsetInViewport) - visibleTop
        return abs(delta) >= 0.5 ? delta : nil
    }

    /// Updates `isAtNewest` without letting non-user layout shifts (keyboard, media loading, incoming messages)
    /// hijack a manual reading position back to the bottom.
    public static func nextIsAtNewest(
        current: Bool,
        isAtFoot: Bool,
        isUserScrolling: Bool,
        isHeadedToFoot: Bool
    ) -> Bool {
        if isAtFoot {
            return (current || isUserScrolling || isHeadedToFoot) ? true : false
        }
        if isUserScrolling { return false }
        if isHeadedToFoot { return true }
        return current
    }

    /// Whether idle geometry changes (keyboard open/close, incoming arrivals) should keep the foot seated over the
    /// composer. Always `false` while scrolled up, dragging, animating a jump, or lifting a message.
    public static func shouldFollowBottom(
        isAtNewest: Bool,
        isUserScrolling: Bool,
        isHeadedToFoot: Bool,
        isFocusedOnMessage: Bool
    ) -> Bool {
        isAtNewest && !isUserScrolling && !isHeadedToFoot && !isFocusedOnMessage
    }
}

/// Pure display rules for a single message carrying a link preview (`N7`): avoids drawing a redundant raw-URL bubble
/// above the same message's `LinkCard` while never merging distinct message IDs or altering inline prose.
public enum ChatLinkDisplay {
    /// The text shown in `TextBubble` for one message that may also draw a `LinkCard` for `linkURL`.
    /// Leaves `text` untouched when editing, quoting, translating, or when the URL appears mid-sentence.
    public static func bubbleText(
        for text: String,
        linkURL: String?,
        hasQuote: Bool,
        hasTranslation: Bool,
        hasPendingEdit: Bool
    ) -> String {
        guard !hasPendingEdit, !hasQuote, !hasTranslation,
            let rawLink = linkURL?.trimmingCharacters(in: .whitespacesAndNewlines), !rawLink.isEmpty,
            URL(string: rawLink) != nil
        else { return text }

        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return "" }

        if matchesURL(trimmed, rawLink) { return "" }

        // Strip a trailing copy of the exact link URL (e.g. Instagram shared post caption + "\n\n<url>")
        // so the URL isn't repeated right above its LinkCard.
        if let range = trimmed.range(of: rawLink, options: [.backwards]),
            range.upperBound == trimmed.endIndex,
            range.lowerBound > trimmed.startIndex
        {
            let before = trimmed[..<range.lowerBound]
            if before.last?.isWhitespace == true || before.last?.isNewline == true {
                return before.trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        return text
    }

    private static func matchesURL(_ lhs: String, _ rhs: String) -> Bool {
        normalize(lhs) == normalize(rhs)
    }

    private static func normalize(_ value: String) -> String {
        var s = value.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.hasSuffix("/") { s.removeLast() }
        return s
    }
}
