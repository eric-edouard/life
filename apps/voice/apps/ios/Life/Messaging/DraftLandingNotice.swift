import LifeMessaging
import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

struct DraftLandingNotice: View {
    /// The chat page showing it; nil on Messaging's list.
    let chat: ChatPageTarget?
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        if let line = door.draftLandingLine, line.chat == chat {
            NoticeBlock(title: line.words, mark: .alert)
                .padding(.vertical, Metrics.Spacing.s)
                .transition(Motion.appears)
                .onDisappear { if door.draftLandingLine == line { door.draftLandingLine = nil } }
        }
    }
}
