import Foundation
import LifeWire

/// One try at unlocking his computer (plan/2026-12-23-unlock-options.md, "How one unlock goes"): the computer makes a
/// key, Face ID opens the password, and only bytes sealed to that key go back. Sent once, never again.
public enum UnlockTry {
    /// What the Keychain gave after Face ID.
    public enum Password: Sendable {
        case read(String)
        case cancelled
        /// Kept before and unreadable now: the enrolled face changed.
        case gone
    }

    public enum End: Sendable, Equatable {
        /// Nil: the password went and no answer came back.
        case answered(UnlockFinishAnswer?)
        /// The computer said why before the password went.
        case refused(String?)
        case outOfReach
        case cancelled
        case faceChanged
    }

    /// `password` is asked only once the computer is ready, so no Face ID is asked for nothing; `sending` once the
    /// sealed bytes leave.
    @preconcurrency @MainActor public static func run(
        api: any LifeAPI, password: () async -> Password, sending: () async -> Void
    ) async -> End {
        let start: UnlockStartAnswer
        do { start = try await api.startUnlock() } catch { return .outOfReach }
        guard start.status == "ready", let key = start.key.flatMap({ Data(base64Encoded: $0) }) else {
            return .refused(start.why)
        }
        let sealed: Data
        switch await password() {
        case .cancelled: return .cancelled
        case .gone: return .faceChanged
        case .read(let password):
            do { sealed = try UnlockSeal.seal(password, to: key) } catch { return .refused(nil) }
        }
        await sending()
        do { return .answered(try await api.finishUnlock(sealed: sealed)) } catch { return .answered(nil) }
    }
}
