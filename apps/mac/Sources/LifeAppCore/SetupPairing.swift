import CoreGraphics
import Foundation
import LifeAppWire
import Observation

/// Step 9, pairing: QR/code generation, 5-minute expiry, late-pairing guidance, and host pairing checks.
@preconcurrency @MainActor @Observable
public final class SetupPairing {
    public enum Mode { case firstPhone, app, paired }

    /// How long a pairing code lives: the connector's `PAIRING_MS` (`apps/server/src/host/http/oauth.ts`), checked by
    /// `macMirrorsTheServersPairingAndPhoneRules`.
    internal static let codeLifetime: Duration = .seconds(300)
    /// How long a code shows before the page says what to check.
    internal static let lateAfter: Duration = .seconds(180)

    public internal(set) var qr: CGImage?
    public internal(set) var code = ""
    public internal(set) var isLoadingCode = false
    public internal(set) var codeExpired = false
    public internal(set) var why: String?
    public internal(set) var isChecking = false
    public internal(set) var checkNote: String?
    /// A code has shown for three minutes and no phone paired: the page says what to check.
    public internal(set) var isLate = false
    public internal(set) var isPaired = false
    public internal(set) var pairedAtEntry = false

    var entered = false
    var codeShown: Task<Void, Never>?

    private let supervisor: Supervisor
    private let host: SetupHost

    init(supervisor: Supervisor, host: SetupHost) {
        self.supervisor = supervisor
        self.host = host
    }

    public var mode: Mode { isPaired ? .paired : pairedAtEntry ? .app : .firstPhone }

    /// The pairing step shown: whether Life was already paired when he came (then nothing closes this window),
    /// and automatically generates a fresh 5-minute QR code so he never hits a redundant second button.
    public func enter() {
        checkNote = nil
        pairedAtEntry = supervisor.info?.phonePaired == true
        entered = true
        isPaired = false
        if qr == nil && !isLoadingCode {
            showCode()
        }
    }

    /// A fresh pairing link (`life pair --link`), its QR and the code inside it that an assistant asks him for,
    /// gone after its 5 minutes or one use: the QR carries a phone's proof, so it never sits on an unattended screen.
    public func showCode() {
        codeShown?.cancel()
        isLoadingCode = true
        codeExpired = false
        isLate = false
        why = nil
        codeShown = Task {
            let result: SetupHost.Ran = await host.run(["pair", "--link"])
            guard !Task.isCancelled else { return }
            isLoadingCode = false
            let out: String = result.out.trimmed
            guard result.code == 0, let link = URL(string: out), let image = host.qrImage(out) else {
                why = "Could not create a pairing code. Check that Life is running on this Mac, then try again."
                return
            }
            code =
                URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "code" }?.value
                ?? ""
            qr = image
            do { try await host.sleep(Self.lateAfter) } catch { return }
            guard !Task.isCancelled else { return }
            isLate = true
            do { try await host.sleep(Self.codeLifetime - Self.lateAfter) } catch { return }
            guard !Task.isCancelled else { return }
            hideCode(expired: true)
        }
    }

    /// The code off the screen: its 5 minutes are up, or he left the step.
    public func hideCode(expired: Bool = false) {
        codeShown?.cancel()
        isLoadingCode = false
        isLate = false
        qr = nil
        code = ""
        codeExpired = expired
    }
}

extension Setup {
    public typealias PairMode = SetupPairing.Mode

    internal static let pairingCodeLifetime: Duration = SetupPairing.codeLifetime
    internal static let pairLateAfter: Duration = SetupPairing.lateAfter

    /// The phone paired while this step shows (never when he opened it with a phone already paired): confirms pairing
    /// at once, then first run asks for Unlock, which needs the phone, and setup ends.
    public func watchPhone() {
        guard pairing.entered, step == .pair, !pairing.pairedAtEntry, !pairing.isPaired,
            supervisor.info?.phonePaired == true
        else { return }
        pairing.isPaired = true
        madeKeyForPhone = false
        pairing.checkNote = nil
        pairing.hideCode()
        if explicit == nil, live.contains(.unlock) {
            keep(.unlock)
            return
        }
        explicit = nil
        // His phone asks for the rest, his voice too: this window never asks for the same thing beside it.
        end(.connected)
    }

    /// Re-read the host without creating a new pairing code or trusting a tap as evidence.
    public func checkPhone() async {
        guard step == .pair, !pairing.isChecking, !pairing.isPaired else { return }
        pairing.isChecking = true
        defer { pairing.isChecking = false }
        await supervisor.refresh()
        watchPhone()
        if !pairing.isPaired {
            pairing.checkNote =
                supervisor.info == nil
                ? "Life couldn’t check pairing right now. Make sure Life is running and try again."
                : "This Mac hasn’t confirmed pairing yet. Keep Life open on your phone and check again."
        }
    }

    /// Defers phone pairing explicitly, keeping setup incomplete and resumable instead of claiming `"You're connected"`.
    public func pairLater() {
        guard step == .pair, !pairing.isPaired, !pairing.pairedAtEntry else { return }
        pairing.hideCode()
        pairing.checkNote = nil
        explicit = nil
        inSourceFlow = false
        keep(.pair)
        if isKeyWaitingForPhone {
            Task { await showWaitingKey() }
            return
        }
        end(.pairLater)
    }

    /// A page opened by itself is done: the window closes without losing a first-run cursor on an explicit detour.
    public func finish() {
        let wasExplicit = explicit != nil || inSourceFlow
        explicit = nil
        inSourceFlow = false
        host.defaults.removeObject(forKey: Self.keptTicked)
        clearPermissionReturnRecord()
        if !wasExplicit { forgetPlace() }
        host.closeWindow()
    }

    /// Setup is over: its kept place and unsaved ticks go, and setup's reporting closes.
    func forgetPlace() {
        host.defaults.removeObject(forKey: Self.keptStep)
        host.defaults.removeObject(forKey: Self.keptTicked)
        host.defaults.removeObject(forKey: Self.aiDeferredInSetup)
        clearPermissionReturnRecord()
        Task { await host.progress.finish() }
    }
}
