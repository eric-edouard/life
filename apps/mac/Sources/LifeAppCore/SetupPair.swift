import Foundation
import LifeAppWire

extension Setup {
    public enum PairMode { case firstPhone, app, paired }

    /// How long a pairing code lives: the connector's `PAIRING_MS` (`apps/server/src/host/http/oauth.ts`), checked by
    /// `macMirrorsTheServersPairingAndPhoneRules`.
    internal static let pairingCodeLifetime: Duration = .seconds(300)
    /// How long a code shows before the page says what to check.
    internal static let pairLateAfter: Duration = .seconds(180)
    public var pairMode: PairMode { paired ? .paired : pairedAtEntry ? .app : .firstPhone }

    // MARK: - Step 9: pairing

    /// The pairing step shown: whether Life was already paired when he came (then nothing closes this window),
    /// and automatically generates a fresh 5-minute QR code so he never hits a redundant second button.
    public func enterPair() {
        pairCheckNote = nil
        pairedAtEntry = supervisor.info?.phonePaired == true
        pairEntered = true
        paired = false
        if qr == nil && !loadingCode {
            showCode()
        }
    }

    /// A fresh pairing link (`life pair --link`), its QR and the code inside it that an assistant asks him for,
    /// gone after its 5 minutes or one use: the QR carries a phone's proof, so it never sits on an unattended screen.
    public func showCode() {
        codeShown?.cancel()
        loadingCode = true
        codeExpired = false
        isPairLate = false
        pairingWhy = nil
        codeShown = Task {
            let result: SetupHost.Ran = await host.run(["pair", "--link"])
            guard !Task.isCancelled else { return }
            loadingCode = false
            let out: String = result.out.trimmed
            guard result.code == 0, let link = URL(string: out), let image = host.qrImage(out) else {
                pairingWhy = "Could not create a pairing code. Check that Life is running on this Mac, then try again."
                return
            }
            pairingCode =
                URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "code" }?.value
                ?? ""
            qr = image
            do { try await host.sleep(Self.pairLateAfter) } catch { return }
            guard !Task.isCancelled else { return }
            isPairLate = true
            do { try await host.sleep(Self.pairingCodeLifetime - Self.pairLateAfter) } catch { return }
            guard !Task.isCancelled else { return }
            hideCode(expired: true)
        }
    }

    /// The code off the screen: its 5 minutes are up, or he left the step.
    public func hideCode(expired: Bool = false) {
        codeShown?.cancel()
        loadingCode = false
        isPairLate = false
        qr = nil
        pairingCode = ""
        codeExpired = expired
    }

    /// The phone paired while this step shows (never when he opened it with a phone already paired): confirms pairing
    /// at once, then first run asks for Unlock, which needs the phone, and setup ends.
    public func watchPhone() {
        guard pairEntered, step == .pair, !pairedAtEntry, !paired, supervisor.info?.phonePaired == true else {
            return
        }
        paired = true
        madeKeyForPhone = false
        pairCheckNote = nil
        hideCode()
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
        guard step == .pair, !checkingPair, !paired else { return }
        checkingPair = true
        defer { checkingPair = false }
        await supervisor.refresh()
        watchPhone()
        if !paired {
            pairCheckNote =
                supervisor.info == nil
                ? "Life couldn’t check pairing right now. Make sure Life is running and try again."
                : "This Mac hasn’t confirmed pairing yet. Keep Life open on your phone and check again."
        }
    }

    /// Defers phone pairing explicitly, keeping setup incomplete and resumable instead of claiming `"You're connected"`.
    public func pairLater() {
        guard step == .pair, !paired, !pairedAtEntry else { return }
        hideCode()
        pairCheckNote = nil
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
