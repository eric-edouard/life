import Foundation
import LifeWire
import Observation

/// His computer's latest screen for Settings > Computer, kept in memory alone: one still at a time while `watch` runs,
/// which is only while that page is in front.
@preconcurrency @MainActor @Observable public final class ComputerStills {
    /// The last still of this visit, a JPEG.
    public private(set) var picture: Data?
    /// The one before it, which a new one fades in over.
    public private(set) var before: Data?
    /// The next one failed: `picture` is older than it should be.
    public private(set) var isOld = false
    /// Why the computer gave none, the last time it was asked.
    public private(set) var why: ComputerScreen.Ending?

    /// From one still's answer to the next one's asking.
    private static let every = Duration.seconds(5)
    /// After a refusal or a failure.
    private static let retryAfter = Duration.seconds(15)

    @ObservationIgnored private let wait: @Sendable (Duration) async throws -> Void

    @preconcurrency
    public init(wait: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }) {
        self.wait = wait
    }

    /// Asks again and again until its task is cancelled, or the computer's answer can't change by asking.
    public func watch(_ api: any LifeAPI) async {
        while !Task.isCancelled {
            let still = try? await api.readComputerStill()
            guard !Task.isCancelled else { return }
            take(still)
            guard why != .off, why != .unsupported else { return }
            do { try await wait(isOld || why != nil ? Self.retryAfter : Self.every) } catch { return }
        }
    }

    /// Leaving the app: nothing of his screen stays, in its switcher either.
    public func forget() { (picture, before, isOld, why) = (nil, nil, false, nil) }

    private func take(_ still: ComputerScreen.Still?) {
        switch still {
        case .picture(let jpeg): (before, picture, isOld, why) = (picture, jpeg, false, nil)
        case nil, .nothing(.failed): (isOld, why) = (true, nil)
        // Locked, asleep, off or not allowed: what it showed before is not what it shows now.
        case .nothing(let ending): (picture, before, isOld, why) = (nil, nil, false, ending)
        }
    }
}
