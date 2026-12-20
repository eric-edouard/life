import Foundation
import LifeAppWire

extension Setup {
    public enum PairMode { case firstPhone, app, paired }

    /// How long a pairing code lives: the connector's `PAIRING_MS` (`apps/server/src/host/http/oauth.ts`), checked by
    /// `macMirrorsTheServersPairingAndPhoneRules`.
    internal static let pairingCodeLifetime: Duration = .seconds(300)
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
    /// gone after its 5 minutes: the QR carries voice's device token, so it never sits on an unattended screen.
    public func showCode() {
        codeShown?.cancel()
        loadingCode = true
        codeExpired = false
        pairingWhy = nil
        codeShown = Task {
            let result: SetupHost.Ran = await host.run(["pair", "--link"])
            guard !Task.isCancelled else { return }
            loadingCode = false
            let out: String = result.out.trimmed
            guard result.code == 0, let link = URL(string: out), let image = host.qrImage(out) else {
                let detail: String = result.err.trimmed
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
    public func watchPhone() {
        guard pairEntered, step == .pair, !pairedAtEntry, !paired, supervisor.info?.phonePaired == true else {
            return
        }
        paired = true
        pairCheckNote = nil
        hideCode()
        Task {
            do { try await host.sleep(.seconds(3)) } catch { return }
            guard step == .pair, paired else { return }
            let endRead = host.progress.start(.webAddressRead, at: .pair)
            var loaded = await address.read()
            if !loaded {
                for _ in 0..<2 {
                    do { try await host.sleep(.seconds(1)) } catch {
                        endRead(.cancelled)
                        return
                    }
                    guard step == .pair, paired else {
                        endRead(.cancelled)
                        return
                    }
                    loaded = await address.read()
                    if loaded { break }
                }
            }
            guard step == .pair, paired else {
                endRead(.cancelled)
                return
            }
            endRead(loaded ? .ok : .failed)
            if !loaded {
                pairCheckNote = "Your phone is paired, but this Mac couldn’t load your web address yet."
                return
            }
            if live.contains(.address) { keep(.address) } else { finish() }
        }
    }

    /// Re-read the host without creating a new pairing code or trusting a tap as evidence.
    public func checkPhone() async {
        guard step == .pair, !checkingPair, !paired else { return }
        checkingPair = true
        defer { checkingPair = false }
        await supervisor.refresh()
        watchPhone()
        if !paired {
            pairCheckNote = "This Mac hasn’t confirmed pairing yet. Keep Life open on your phone and check again."
        }
    }

    /// Retries loading the web address after pairing succeeded but the gateway was transiently unreachable.
    public func retryAddressAfterPair() async {
        guard step == .pair, paired, !checkingPair else { return }
        checkingPair = true
        defer { checkingPair = false }
        let endRead = host.progress.start(.webAddressRead, at: .pair)
        let loaded = await address.read()
        guard step == .pair, paired else {
            endRead(.cancelled)
            return
        }
        endRead(loaded ? .ok : .failed)
        if !loaded {
            pairCheckNote = "Your phone is paired, but this Mac couldn’t load your web address yet."
            return
        }
        pairCheckNote = nil
        if live.contains(.address) { keep(.address) } else { finish() }
    }

    /// Setup's end: its kept place cleared, setup reporting closed, and the window closed.
    public func finish() {
        explicit = nil
        host.defaults.removeObject(forKey: Self.keptStep)
        Task { await host.progress.finish() }
        host.closeWindow()
    }

}
