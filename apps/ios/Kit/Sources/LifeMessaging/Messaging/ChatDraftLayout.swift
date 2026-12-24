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
