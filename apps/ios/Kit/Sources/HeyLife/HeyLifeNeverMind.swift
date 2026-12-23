import Foundation

/// Whether a follow-up takes his request back ("never mind", "laisse tomber") and says nothing else. Any other word
/// makes it words for Life, which reads them.
enum HeyLifeNeverMind {
    static func isAll(of words: String) -> Bool {
        let said = words.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            .split { !$0.isLetter && !$0.isNumber }.joined(separator: " ")
        let takesBack =
            "never ?mind|forget (?:it|that|about it)|cancel(?: (?:it|that))?|laisse tomber|oublie(?: ca)?|annule(?: ca)?"
        let around = "no|non|oh|ah|ok|okay|actually|sorry|finalement|en fait|pardon"
        return said.range(
            of: "^(?:(?:\(around)) )*(?:\(takesBack))(?: (?:\(around)|\(takesBack)))*$", options: .regularExpression)
            != nil
    }
}
