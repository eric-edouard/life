#if DEBUG
    import Foundation
    import Glance
    import LifeThreadState

    /// `-e2eHeyLife YES`: a made-up "Hey Life" ask with no pendant, one state a step: 1 his request sent, 2 his voice again,
    /// 3 his new words, or 4 alone: his words said and Life checking his voice, or 5 alone: his words, their recording
    /// waited for too long. Everything else is the app's own: the window that closes is the real one.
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
                thread.checkingHeyLife(ask: ask, .confirming, now)
                thread.speechEnded(wakeStart: wake, at: now)
            case 5:
                // 10 s of the wait already gone, its join window still open.
                let end = now.addingTimeInterval(-10)
                let wake = end.addingTimeInterval(-3)
                thread.noteSpokenWake(start: wake, end: end)
                guard let ask = thread.heyLife.shown?.id else { return }
                thread.heardWords("Hey Life, plan my week", start: wake, end: end, ask: ask)
                thread.checkingHeyLife(ask: ask, .confirming, end)
                thread.speechEnded(wakeStart: wake, at: end)
                thread.checkingHeyLife(ask: ask, .recording, end, "not_his")
            default: break
            }
        }
    }
#endif
