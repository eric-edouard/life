import LifeActions
import LifeUI
import LocalAuthentication
import MacLink

/// What Unlock asks of Face ID itself. The password is `MacPassword`'s, the one item this iPhone keeps for a computer
/// (plan/2026-12-23-unlock-options.md, section 1). Nonisolated: a look waits on Face ID off the main actor.
nonisolated enum UnlockKey {
    /// The signing keys of the Unlock this replaced.
    private static let oldAccount = "app.life.unlock.key"

    /// A lockout is Face ID that waits for his passcode, not one he has to turn on.
    static var hasFaceID: Bool {
        let context = LAContext()
        var error: NSError?
        let can = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error)
        return context.biometryType == .faceID && (can || error?.code == LAError.biometryLockout.rawValue)
    }

    /// Face ID now, for saving: locked when waiting for his passcode, cancelled when he stopped or it failed.
    static func look(_ reason: String) async -> UnlockStore.Look {
        let context = LAContext()
        // Face ID only, never the passcode in its place.
        context.localizedFallbackTitle = ""
        do {
            return try await context.evaluatePolicy(
                .deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) ? .passed : .cancelled
        } catch let error as LAError where error.code == .biometryLockout {
            return .locked
        } catch {
            return .cancelled
        }
    }

    static func deleteOldKeys() { Keychain.app.delete(oldAccount) }
}

extension UnlockStore.Device {
    static let iPhone = UnlockStore.Device(
        hasFaceID: { UnlockKey.hasFaceID }, look: { await UnlockKey.look($0) },
        deleteOldKeys: { UnlockKey.deleteOldKeys() }, feel: { Haptics.play($0 ? .success : .error) })
}
