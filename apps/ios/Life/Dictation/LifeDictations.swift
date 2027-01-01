import LifeThreadState
import Observation

/// Life's field's dictations: the thread's, which goes on while he uses the rest of the app, and the one of a page
/// opened meanwhile, so that page's field is its own.
@MainActor @Observable final class LifeDictations {
    /// What the thread's field holds beside its dictation while a page has the field.
    struct Held {
        var text = ""
        var attachments: [AskAttachment] = []
    }

    let thread = FieldDictationRun()
    let page = FieldDictationRun()
    var held: Held?

    /// A dictation said in the thread isn't over, or waits there with its words.
    var isThreadKept: Bool {
        held != nil
            || (thread.dictation.isUnfinished
                && thread.dictation.recoveryTarget == ComposerOwner.thread.recoveryTargetKey)
    }

    func stop() {
        thread.suspend(clearProblem: true)
        page.suspend(clearProblem: true)
    }

    /// Nothing said for one Life goes to another. The run he sees is its field's to stop (`Dictating`).
    func pairingChanged(shown: FieldDictationRun?) {
        held = nil
        for run in [thread, page] where run !== shown { run.suspend(clearProblem: true) }
    }
}
