import LifeUI
import SwiftUI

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
