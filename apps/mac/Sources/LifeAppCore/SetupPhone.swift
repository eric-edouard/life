import Foundation
import LifeAppWire

extension Setup {
    public enum PhoneMode { case firstPhone, app, paired }

    /// How long a pairing code lives: the connector's `PAIRING_MS` (`apps/server/src/host/http/oauth.ts`), checked by
    /// `macMirrorsTheServersPairingAndPhoneRules`.
    internal static let pairingCodeLifetime: Duration = .seconds(300)
    public var phoneMode: PhoneMode { paired ? .paired : pairedAtEntry ? .app : .firstPhone }

    // MARK: - Step 9: his phone

    /// The phone step shown: whether Life was already paired when he came (then nothing closes this window),
    /// and automatically generates a fresh 5-minute QR code so he never hits a redundant second button.
    public func enterPhone() {
        pairedAtEntry = supervisor.info?.phonePaired == true
        phoneEntered = true
        paired = false
        if qr == nil && !loadingCode {
            showCode()
        }
    }

    /// A fresh pairing link (`life pair --link`), its QR and the code inside it that an assistant asks him for,
    /// gone after its 5 minutes: the QR carries voice's device token, so it never sits on an unattended screen.
    public func showCode() {
        codeShown?.cancel()
        loadingCode = true
        codeExpired = false
        pairingWhy = nil
        codeShown = Task {
            let result = await host.run(["pair", "--link"])
            guard !Task.isCancelled else { return }
            loadingCode = false
            let out = result.out.trimmed
            guard result.code == 0, let link = URL(string: out), let image = host.qrImage(out) else {
                let detail = result.err.trimmed
                pairingWhy = detail.isEmpty ? "Could not create a pairing code." : detail
                return
            }
            pairingCode =
                URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "code" }?.value
                ?? ""
            qr = image
            do { try await host.sleep(Self.pairingCodeLifetime) } catch { return }
            guard !Task.isCancelled else { return }
            hideCode(expired: true)
        }
    }

    /// The code off the screen: its 5 minutes are up, or he left the step.
    public func hideCode(expired: Bool = false) {
        codeShown?.cancel()
        loadingCode = false
        qr = nil
        pairingCode = ""
        codeExpired = expired
    }

    /// The phone paired while this step shows (never when he opened it with a phone already paired): three seconds after,
    /// so he reads that it happened, the web address step, or the end when this Mac already has its address.
    func watchPhone() {
        guard phoneEntered, step == .phone, !pairedAtEntry, !paired, supervisor.info?.phonePaired == true else {
            return
        }
        paired = true
        Task {
            do { try await host.sleep(.seconds(3)) } catch { return }
            await address.read()
            if live.contains(.address) { keep(.address) } else { finish() }
        }
    }

    /// Setup's end: its kept place cleared, the window closed.
    public func finish() {
        explicit = nil
        host.defaults.removeObject(forKey: Self.keptStep)
        host.closeWindow()
    }

}
