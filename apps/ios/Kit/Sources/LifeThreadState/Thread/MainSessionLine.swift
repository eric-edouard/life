import Foundation
import LifeWire

/// A line the session streams before its answer. A `step` after words starts the answer again (it is the text after the
/// last tool call), so the blocks and words so far are dropped.
enum MainSessionLine: Equatable {
    /// Where his ask stands before anything thinks: Life has it, or it waits behind his last ask.
    case status(LiveAnswer.Stage)
    case thinking
    case step(verb: String, what: String)
    case words(String)
    /// A block Life checked: the words after it are a new stretch (the block itself shows in the settled answer).
    case block
    case reaction(String)

    init?(_ data: Data) {
        guard let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let kind = o["kind"] as? String
        else { return nil }
        switch kind {
        case "status":
            switch o["state"] as? String {
            case "received": self = .status(.received)
            case "queued": self = .status(.queued)
            default: return nil
            }
        case "thinking": self = .thinking
        case "step": self = .step(verb: o["verb"] as? String ?? "", what: o["what"] as? String ?? "")
        case "words": guard let text = o["text"] as? String else { return nil }; self = .words(text)
        case "reaction": guard let with = o["with"] as? String else { return nil }; self = .reaction(with)
        case "block": self = .block
        default: return nil
        }
    }
}
