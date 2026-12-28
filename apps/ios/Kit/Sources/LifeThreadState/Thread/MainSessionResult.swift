import Foundation
import LifeWire

enum MainSessionResult: Equatable {
    case reply(entry: Int, replyEntry: Int?, text: String, refs: [String], reaction: String?, acts: [MainSessionAct])
    case error(what: String, entry: Int?, code: MainSessionErrorCode?, action: MainSessionFailureAction? = nil)
    /// The server's replay of a key it has not answered yet: Life is still on it.
    case working

    init(_ text: String) {
        let o = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] ?? [:]
        if o["kind"] == nil, o["entry"] is Int { self = .working; return }
        if o["kind"] as? String == "reply", let entry = o["entry"] as? Int {
            self = .reply(
                entry: entry, replyEntry: o["replyEntry"] as? Int, text: o["text"] as? String ?? "",
                refs: o["refs"] as? [String] ?? [],
                reaction: o["reaction"] as? String,
                acts: (o["acts"] as? [[String: Any]] ?? []).compactMap(MainSessionAct.init))
        } else {
            self = .error(
                what: o["what"] as? String ?? "Life did not say why.", entry: o["entry"] as? Int,
                code: (o["code"] as? String).map { MainSessionErrorCode(rawValue: $0) ?? .unknown },
                action: (o["action"] as? String).map { MainSessionFailureAction(rawValue: $0) ?? .unknown })
        }
    }
}
