import Foundation
import Testing

/// Small async polling helper shared across Mac `HelperTests`.
@MainActor
internal enum FakeOverview {
    internal static func eventually(
        _ what: String, limit: Duration = .seconds(2), _ holds: @MainActor () -> Bool
    ) async {
        let deadline = ContinuousClock.now + limit
        while !holds() && ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(holds(), "\(what)")
    }
}
