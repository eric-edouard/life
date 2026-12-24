import LifeActions
import LifeUI
import LocalAuthentication
import MacLink

/// What Unlock asks of Face ID itself. The password is `MacPassword`'s, the one item this iPhone keeps for a computer
/// (plan/2026-12-23-unlock-options.md, section 1). Nonisolated: a look waits on Face ID off the main actor.
nonisolated enum UnlockKey {
    /// The signing keys of the Unlock this replaced.
    private static let oldAccount = "app.life.unlock.key"

    static var hasFaceID: Bool {
        let context = LAContext()
        return context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
            && context.biometryType == .faceID
    }

    /// Face ID now, for saving: false when it failed or he cancelled.
    static func look(_ reason: String) async -> Bool {
        let context = LAContext()
        // Face ID only, never the passcode in its place.
        context.localizedFallbackTitle = ""
        do {
            return try await context.evaluatePolicy(
                .deviceOwnerAuthenticationWithBiometrics, localizedReason: reason)
        } catch {
            return false
        }
    }

    static func deleteOldKeys() { Keychain.app.delete(oldAccount) }
}

extension UnlockStore.Device {
    static let iPhone = UnlockStore.Device(
        hasFaceID: { UnlockKey.hasFaceID }, look: { await UnlockKey.look($0) },
        deleteOldKeys: { UnlockKey.deleteOldKeys() }, feel: { Haptics.play($0 ? .success : .error) })
}
