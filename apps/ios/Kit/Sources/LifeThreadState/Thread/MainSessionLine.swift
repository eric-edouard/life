import Foundation
import LifeWire

/// A step separates public updates from the next words. Only the settled answer has interactive blocks.
enum MainSessionLine: Equatable {
    /// Where his ask stands before anything thinks: Life has it, or it waits behind his last ask.
    case status(LiveAnswer.Stage)
    case thinking(entry: Int?, replyEntry: Int?)
    case compacting(Bool)
    case step(verb: String, what: String)
    case words(String)
    /// A block's opening fence just started streaming (e.g. `visual`), so the phone can reserve its in-place slot.
    case blockLoading(String)
    /// Incremental decoded HTML delta for an actively streaming `visual` block.
    case blockDelta(type: String, html: String)
    /// A block Life checked: decoded in-place so visuals render progressively while trailing text streams below.
    case block(LifeBlock?)
    case reaction(String)
    /// A Face ID check to confirm in place (`request_owner_face_id` on his phone's ask): its card and that card's version.
    case faceID(ref: String, cardVersion: String)

    init?(_ data: Data) {
        guard let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let kind = o["kind"] as? String
        else { return nil }
        switch kind {
        case "status" where o["state"] as? String == "received": self = .status(.received)
        case "status" where o["state"] as? String == "queued": self = .status(.queued)
        case "thinking": self = .thinking(entry: o["entry"] as? Int, replyEntry: o["replyEntry"] as? Int)
        case "compacting":
            guard let active = o["active"] as? Bool else { return nil }
            self = .compacting(active)
        case "step": self = .step(verb: o["verb"] as? String ?? "", what: o["what"] as? String ?? "")
        case "words": guard let text = o["text"] as? String else { return nil }; self = .words(text)
        case "reaction": guard let with = o["with"] as? String else { return nil }; self = .reaction(with)
        case "block_loading":
            guard let type = o["type"] as? String else { return nil }
            self = .blockLoading(type)
        case "block_delta":
            guard let type = o["type"] as? String, let html = o["html"] as? String else { return nil }
            self = .blockDelta(type: type, html: html)
        case "block":
            if let type = o["type"] as? String,
                let rawBody = o["block"],
                JSONSerialization.isValidJSONObject(rawBody),
                let bodyData = try? JSONSerialization.data(withJSONObject: rawBody)
            {
                self = .block(LifeBlock(kind: type, json: bodyData))
            } else {
                self = .block(nil)
            }
        case "face_id":
            guard let ref = o["ref"] as? String, let cardVersion = o["cardVersion"] as? String else { return nil }
            self = .faceID(ref: ref, cardVersion: cardVersion)
        default: return nil
        }
    }
}
