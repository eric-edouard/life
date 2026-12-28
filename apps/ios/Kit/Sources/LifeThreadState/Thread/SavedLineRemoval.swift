import LifeWire
import Observation

/// Remove on one saved line, from its sheet. What goes with it is read as the sheet opens, and only a confirm of
/// exactly that removes it.
@preconcurrency @MainActor @Observable
public final class SavedLineRemoval {
    public enum Phase: Equatable, Sendable {
        /// `preview`, once read, is what Remove asks about.
        case open
        case reading
        case removing
        /// It was gone before this sheet opened.
        case alreadyRemoved
        case removed
    }

    public private(set) var phase = Phase.open
    public private(set) var preview: SavedLinePreview?
    /// To-dos that may still be on his list once it is `removed`.
    public private(set) var todosLeft = 0
    /// Why the last try did nothing, in words.
    public private(set) var failure: String?
    public var isBusy: Bool { phase == .reading || phase == .removing }

    private let call: @Sendable (_ confirm: String?) async throws -> SavedLineAnswer

    /// `call` asks Life: with no `confirm` what would go, with one the removal itself.
    @preconcurrency
    public init(call: @escaping @Sendable (_ confirm: String?) async throws -> SavedLineAnswer) { self.call = call }

    /// What would go with it, read once.
    public func read() async {
        guard preview == nil else { return }
        await send(confirm: nil)
    }

    /// Removes what `shown` said. True when what would go has changed since: `preview` is the new set, to ask again.
    public func remove(_ shown: SavedLinePreview) async -> Bool {
        await send(confirm: shown.confirm)
        return phase == .open && failure == nil
    }

    private func send(confirm: String?) async {
        guard phase == .open else { return }
        (phase, failure) = (confirm == nil ? .reading : .removing, nil)
        do {
            switch try await call(confirm) {
            case .asks(let next): (phase, preview) = (.open, next)
            case .removed(let left): (phase, todosLeft) = (.removed, left)
            }
        } catch {
            let why = MCPError.of(error)
            if why == .alreadyRemoved {
                // After a confirm whose answer was lost, it is this sheet's own removal that stands; what became of
                // its to-dos was in that answer.
                (phase, todosLeft) = confirm == nil ? (.alreadyRemoved, 0) : (.removed, preview?.todos ?? 0)
            } else {
                (phase, failure) = (.open, why.reason)
            }
        }
    }
}
