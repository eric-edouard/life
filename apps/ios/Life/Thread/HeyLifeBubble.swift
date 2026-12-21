import Glance
import SwiftUI

/// A "Hey Life" ask in the thread while no entry of Life's shows it (`LifeThread.heyLifeBubble`): his "Hey Life…"
/// bubble, which says inside it what `HeyLifePresentation` says (listening, transcribing, or why it ended, with its one
/// action), the Live Activity's words. This is his side, not Life's work, so nothing shows on Life's side until the
/// entry lands. An end for a reason only the phone knows stays here until anything newer lands in the thread.
/// While his live words show, a Send pill sends them as his ask now (`LifeThread.sendHeyLifeWords`).
struct HeyLifeBubble: View {
    let ask: HeyLifeState
    var send: (() -> Void)?
    var cancel: (() -> Void)?

    var body: some View {
        // Never `.waiting`: its "Waiting for a connection" is a typed ask's, and the status inside says where this is.
        let shown = HeyLifePresentation(ask)
        // His words so far once the computer previews them (`HeyLifePresentation.words`).
        ThreadTurnQuestion(
            words: shown.words ?? "Hey Life…", heyLife: shown, heyLifeSend: ask.canSend ? send : nil,
            heyLifeCancel: ask.canCancel ? cancel : nil)
    }
}
