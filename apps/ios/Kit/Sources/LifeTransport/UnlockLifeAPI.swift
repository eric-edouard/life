import Foundation
import LifeWire

/// Unlocking his paired computer from iPhone over the Mac link (`MCPClient+Unlock`).
public protocol UnlockLifeAPI: Sendable {
    /// Unlock from iPhone, on the Mac link only (`MCPClient+Unlock`): the key for one try, then the sealed password.
    func startUnlock() async throws -> UnlockStartAnswer
    func finishUnlock(sealed: Data) async throws -> UnlockFinishAnswer
}
