import LifeActions
import LifeNavigation
import LifeUI
import LocalAuthentication

/// Saving the computer password requires a fresh biometric check on this iPhone.
nonisolated enum UnlockKey {
    static var hasBiometry: Bool { PhoneBiometry.current.available }

    static func look(_ reason: String) async -> UnlockStore.Look {
        let context = LAContext()
        // No passcode fallback for Unlock.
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
}

extension UnlockStore.Device {
    static let iPhone = UnlockStore.Device(
        hasBiometry: { UnlockKey.hasBiometry }, look: { await UnlockKey.look($0) },
        feel: { Haptics.play($0 ? .success : .error) })
}
