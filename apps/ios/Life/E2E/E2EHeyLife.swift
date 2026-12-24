#if DEBUG
    import Foundation
    import LifeThreadState

    /// `-e2eHeyLife YES`: a made-up "Hey Life" ask with no pendant, one state a step: 1 his request sent, 2 his voice again,
    /// 3 his new words, or 4 alone: his words said and Life checking his voice. Everything else is the app's own: the window that closes is the real one.
    enum E2EHeyLife {
        static func reach(_ step: Int, on thread: LifeThread) {
            let now = E2E.now()
            switch step {
            case 1:
                let wake = now.addingTimeInterval(-3)
                thread.noteSpokenWake(start: wake, end: wake.addingTimeInterval(1))
                guard let ask = thread.heyLife.shown?.id else { return }
                let words = "Hey Life, plan my week"
                thread.heardWords(words, start: wake, end: now, ask: ask)
                thread.speechEnded(wakeStart: wake, at: now)
                _ = thread.sendHeyLifeWords(words, ask: ask, speechEnd: now, audioStart: wake, audioEnd: now)
            case 2:
                thread.heardLevel(0.8, at: now)
            case 3:
                guard let ask = thread.heyLife.shown, let since = ask.activeStartedAt else { return }
                thread.heardWords("and keep Friday free", start: since, end: now, ask: ask.id)
            case 4:
                let wake = now.addingTimeInterval(-3)
                thread.noteSpokenWake(start: wake, end: wake.addingTimeInterval(1))
                guard let ask = thread.heyLife.shown?.id else { return }
                thread.heardWords("Hey Life, plan my week", start: wake, end: now, ask: ask)
                thread.speechEnded(wakeStart: wake, at: now)
            default: break
            }
        }
    }
#endif
