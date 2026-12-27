import LifeReadState
import LifeUI
import SwiftUI

/// Messaging's out-of-reach mark inline at the top of a sheet (forward, chat info, edited versions, Messaging's settings,
/// the draft's landing page): a sheet covers the app's `ConnectionToast`, so it says it in place.
struct MessagingOutOfReach: View {
    @Environment(LifeReachability.self) private var reachability
    @Environment(HostUpdates.self) private var hostUpdates: HostUpdates?

    var body: some View {
        if !reachability.isOffline, hostUpdates?.isUpdatingComputer == true {
            NoticeBlock(
                title: "Your computer is updating",
                message:
                    "Life restarts there and comes back by itself. Messages to other people can go once it’s back.",
                mark: .mac
            )
            .transition(Motion.appears)
        } else if reachability.isOutOfReach {
            let notice = OutOfReachNotice.of(isOffline: reachability.isOffline)
            NoticeBlock(
                title: notice.title, message: notice.messagingLine(since: reachability.outOfReachSince),
                mark: notice.mark
            )
            .transition(Motion.appears)
        }
    }
}
