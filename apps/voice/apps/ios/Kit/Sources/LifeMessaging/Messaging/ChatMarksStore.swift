import LifeActions
import LifeWire
import Foundation
import Observation

/// The list, archive and page show one optimistic mark and one running tap per chat.
@MainActor @Observable
public final class ChatMarksStore {
    var values: [ChatPageTarget: ChatMarks] = [:]
    var pageOwned: Set<ChatPageTarget> = []
    public let runs: ActionRuns<ChatMarkKey>
    public init(now: @escaping @Sendable () -> Date = { Date() }) { runs = ActionRuns(now: now) }
}
