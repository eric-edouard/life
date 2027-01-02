import Foundation

/// Live Activity push token registration and activity enrollment endpoints.
public protocol LifeActivityAPI: Sendable {
    func readActivityOffer() async throws -> ActivityOffer?
    func confirmActivity(_ code: ActivityConfirmation?) async throws
    /// A Live Activity push token (hex): push-to-start when `askId` is nil, else one ask's (`PUT /live-activity-token`).
    func setLiveActivityToken(_ hex: String, askId: UUID?) async throws
    /// Clears this phone's Live Activity push tokens (`DELETE /live-activity-token`).
    func clearLiveActivityTokens() async throws
}
