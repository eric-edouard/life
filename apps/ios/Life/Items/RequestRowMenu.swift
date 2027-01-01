import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Shared long-press context menu for thread request rows and bodies: optional Hide from thread (opted in by compact
/// grouped rows), Later (when `ask` has a server-chosen return time), and Copy title.
struct RequestRowMenu: View {
    let ask: RequestThreadItem
    let copyTitle: String
    var onDismiss: (() -> Void)?

    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards

    var body: some View {
        if let onDismiss {
            Button(PhoneCopy.hideFromThread, action: onDismiss)
        }
        if cards.replacedInView(ask.ref) == nil,
            let laterEffect = ask.rowLongPressLaterEffect(isQueued: cards.isQueued(ask.ref), now: life.now())
        {
            Button(action: later) {
                Text(UICopy.later)
                Text(laterEffect)
            }
        }
        Button(PhoneCopy.copyTitle) {
            UIPasteboard.general.string = copyTitle
        }
    }

    private func later() {
        let target = life.pairedLife
        Task { await life.later(ask.ref, for: target) }
    }
}
