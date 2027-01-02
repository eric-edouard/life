import CoreGraphics
import FieldDictation
import Foundation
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

    /// How a dictation of the thread's ended while he was elsewhere, for the bar to say (`DictationBar`).
    enum Ending: Equatable {
        case kept, sent, notSent
        case failed(String)
    }

    let thread = FieldDictationRun()
    let page = FieldDictationRun()
    var held: Held?
    var ending: Ending?
    /// The room the page in front keeps at its bottom (`dictationBarOverFoot`), its last while none says.
    private(set) var bottomRoom: CGFloat = 0
    /// What each page in front says: of two side by side, or one in another, the most counts.
    @ObservationIgnored private var rooms: [UUID: CGFloat] = [:]

    func keep(_ room: CGFloat?, for page: UUID) {
        rooms[page] = room
        if let most = rooms.values.max(), most != bottomRoom { bottomRoom = most }
    }

    /// A dictation said in the thread records, or its words are being written.
    var isThreadRunning: Bool {
        thread.dictation.phase != .rest
            && thread.dictation.recoveryTarget == ComposerOwner.thread.recoveryTargetKey
    }

    /// When the one said in the thread began, while it records.
    var threadRecordsSince: Date? {
        isThreadRunning && thread.dictation.phase != .writing ? thread.dictation.runStarted : nil
    }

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

    /// Nothing said for one Life goes to another, words already written included.
    func pairingChanged() {
        (held, ending) = (nil, nil)
        stop()
        thread.dictation.dropLanded()
        page.dictation.dropLanded()
    }
}
