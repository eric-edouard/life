import LifeThreadState
import LifeUI
import SwiftUI
import Synchronization

/// Explicit vertical alignment guide marking the bottom edge of the owner's last bubble in a thread.
private enum SentBubbleEndAlignment: AlignmentID {
    nonisolated static func defaultValue(in context: ViewDimensions) -> CGFloat {
        context[.bottom]
    }
}

extension VerticalAlignment {
    nonisolated static let sentBubbleEnd = VerticalAlignment(SentBubbleEndAlignment.self)
}

/// Zero-height marker (avoids `.frame(height: 0)` flagged by `swift-no-fixed-height-or-single-line`).
struct SentBubbleEndAnchor: View {
    var hasReplyHeader = false
    var hasPressLine = false
    var hasPendantLine = false
    var isWaiting = false
    @ScaledMetric(relativeTo: .body) private var headerRoom = Metrics.replyHeaderRoom
    @ScaledMetric(relativeTo: .body) private var pressLineRoom = Metrics.pressLineRoom
    @ScaledMetric(relativeTo: .caption2) private var pendantLineRoom = Metrics.pendantLineRoom
    @ScaledMetric(relativeTo: .body) private var waitingRoom = Metrics.waitingRoom

    var body: some View {
        let room =
            (hasReplyHeader ? headerRoom : 0) + (hasPressLine ? pressLineRoom : 0)
            + (hasPendantLine ? pendantLineRoom : 0) + (isWaiting ? waitingRoom : 0)
        ZeroHeight { EmptyView() }.alignmentGuide(.sentBubbleEnd) { $0[.bottom] - room }
    }
}

private struct ZeroHeight: Layout {
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize { .zero }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {}
}

/// Written in nonisolated `AnswerRoomLayout.placeSubviews` from placed bounds so `ThreadView` knows whether room
/// remains without an extra bubble geometry observer (`Mutex` satisfies `swift-unchecked-sendable`).
nonisolated final class AnswerRoomFlag: Sendable {
    private let state = Mutex(false)
    var hasRoom: Bool {
        get { state.withLock { $0 } }
        set { state.withLock { $0 = newValue } }
    }
}

/// Holds the live visible viewport height for `AnswerRoomLayout` without invalidating the enclosing view's `body`.
@Observable final class AnswerRoomViewport {
    var height: CGFloat = 0
    /// Updated during `placeSubviews` so scroll geometry knows whether the last answer still fits inside the room,
    /// without observing it in `ThreadView.body`.
    @ObservationIgnored let flag = AnswerRoomFlag()
    var hasRoom: Bool { flag.hasRoom }
}

/// Wraps a thread's content stack so `AnswerRoomViewport.height` is observed only here, never in `ThreadView.body`.
/// Stores the built `content` value so viewport changes (e.g. keyboard frames) never re-run the thread's `ForEach` closure.
struct AnswerRoomContainer<Content: View>: View {
    let viewport: AnswerRoomViewport
    let sentEndInset: CGFloat
    let content: Content

    init(viewport: AnswerRoomViewport, sentEndInset: CGFloat, @ViewBuilder content: () -> Content) {
        self.viewport = viewport
        self.sentEndInset = sentEndInset
        self.content = content()
    }

    var body: some View {
        AnswerRoomLayout(
            viewportHeight: viewport.height,
            sentEndInset: sentEndInset,
            flag: viewport.flag
        ) {
            content
        }
    }
}

/// One-pass layout returning `max(naturalHeight, sentBubbleEnd + V - P)`.
/// When no child sets `.sentBubbleEnd` (no owner bubble drawn), returns `naturalHeight` with zero room.
/// `sizeThatFits` is pure; `flag.hasRoom` is updated in `placeSubviews` from the placed bounds.
struct AnswerRoomLayout: Layout {
    let viewportHeight: CGFloat
    let sentEndInset: CGFloat
    let flag: AnswerRoomFlag

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let child = subviews.first else { return .zero }
        let dims = child.dimensions(in: proposal)
        let sentEnd = dims[explicit: .sentBubbleEnd]
        let height = CGFloat(
            ThreadAnswerRoom.contentHeight(
                naturalHeight: Double(dims.height),
                sentBubbleEnd: sentEnd.map(Double.init),
                viewportHeight: Double(viewportHeight),
                sentEndInset: Double(sentEndInset)
            )
        )
        return CGSize(width: proposal.width ?? dims.width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let child = subviews.first else {
            flag.hasRoom = false
            return
        }
        let naturalHeight = child.sizeThatFits(proposal).height
        flag.hasRoom = bounds.height > naturalHeight + 0.5
        child.place(at: bounds.origin, anchor: .topLeading, proposal: proposal)
    }
}
