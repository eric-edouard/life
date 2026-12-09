import LifeConnector
import LifeUI
import SwiftUI

/// The notice at the end of the thread says "You're offline" or "Your computer isn't answering" while Life cannot be reached,
/// then, once, settles in place: "Back" with how many of his answers went. No tap and not in the count. While a tapped
/// notification's read is under way, it says Life's words are on their way.
struct Notices: View {
    @Environment(LifeStore.self) private var life
    /// What the notice said while it stood, so it settles in place with the same title and mark.
    @State private var was: OutOfReachNotice?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            if life.isOutOfReach {
                let notice = OutOfReachNotice.of(isOffline: life.isOffline)
                NoticeBlock(
                    title: notice.title(since: life.outOfReachSince), message: line, mark: notice.mark,
                    id: AID.noticeOutOfReach
                )
                .transition(Motion.appears)
                .onAppear { was = notice }
                .onChange(of: notice) { was = notice }
            } else if let back = life.asks.caughtUp, let was {
                NoticeBlock(
                    title: was.title,
                    message: back.sent == 0 ? "Back · caught up" : "Back online · \(back.sent) sent",
                    isSettled: true, mark: was.mark
                )
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(back.sent == 0 ? "Back · caught up" : "Back online · \(back.sent) sent")
                .accessibilityIdentifier(AID.noticeBack)
                .task {
                    try? await Task.sleep(for: .seconds(4))
                    life.asks.caughtUp = nil
                }
            } else if life.isReadingForTap {
                HStack(spacing: Metrics.Spacing.s) {
                    Spinner(size: .small)
                    Text("Reading what Life sent…").font(.line).foregroundStyle(Palette.muted)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .animation(Motion.standard, value: life.isOutOfReach)
    }

    /// The prototype's line under the title: what he does waits (or how many wait).
    private var line: String {
        let waiting = life.asks.queued.entries.count
        return life.isOffline ? (waiting > 0 ? "\(waiting) waiting to go" : "What you do waits") : "Nothing is lost"
    }
}

/// Messaging's out-of-reach mark (P6), first under the title of each Messaging screen, never over its content: the
/// thread's `NoticeBlock` with `OutOfReachNotice`'s plain title and mark, and since when then Messaging's words under
/// it, where nothing waits to go. Empty while Life is in reach.
struct MessagingOutOfReach: View {
    @Environment(LifeStore.self) private var life

    var body: some View {
        if life.isOutOfReach {
            let notice = OutOfReachNotice.of(isOffline: life.isOffline)
            NoticeBlock(
                title: notice.title, message: notice.messagingLine(since: life.outOfReachSince), mark: notice.mark
            )
            .transition(Motion.appears)
        }
    }
}
