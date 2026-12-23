import Foundation
import Security

/// The root helper's rules, pure: what it accepts and how it edits the lock screen's right
/// (plan/2026-12-21-your-host-and-your-data.md, Part 4).
public enum UnlockRules {
    /// Our rule's name in the authorization database.
    public static let rule = "app.life.unlock"
    /// Apple's own password rule: it always stays, and always runs before ours.
    public static let passwordRule = "use-login-window-ui"
    /// A grant is one DER ECDSA P-256 signature: never longer than this.
    public static let maxGrant = 128

    /// Its verbs, each with no argument. `sudo` lets his user run only `challenge`, `grant` and `repair`; `install` and
    /// `remove` run only inside his admin prompt's root script.
    public enum Verb: String, CaseIterable, Sendable {
        case challenge, grant, install, remove, repair
    }

    /// The right with our rule appended last, so Apple's password rule (and any other) still runs first and ours can
    /// never block it. A stock right (only the password rule) gets `k-of-n` 1, so one rule allowing is enough; a right
    /// already in "any one rule allows" (`k-of-n` 1, another app's plug-in beside the password rule) keeps every rule
    /// and its order. Nil without the password rule, or when the right needs all of several rules (a managed Mac):
    /// `k-of-n` 1 would turn "all of them" into "any one".
    public static func rightWithOurs(_ right: [String: Any]) -> [String: Any]? {
        let others = ((right["rule"] as? [String]) ?? [passwordRule]).filter { $0 != rule }
        guard others.contains(passwordRule), others == [passwordRule] || right["k-of-n"] as? Int == 1 else {
            return nil
        }
        var out = right
        out["rule"] = others + [rule]
        out["k-of-n"] = 1
        return out
    }

    /// The verb a command line names, only with exactly one argument.
    public static func verbOf(_ arguments: [String]) -> Verb? {
        arguments.count == 2 ? Verb(rawValue: arguments[1]) : nil
    }

    /// Most stdin a grant takes: its hex and a line end.
    public static let maxGrantInput = maxGrant * 2 + 1

    /// A grant read from stdin as hex: a DER signature's plausible size, else nil.
    public static func grantOf(_ input: Data) -> Data? {
        guard let text = String(data: input, encoding: .utf8) else { return nil }
        let hex = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard hex.count.isMultiple(of: 2), hex.allSatisfy(\.isHexDigit) else { return nil }
        var bytes: [UInt8] = []
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            guard let byte = UInt8(hex[index..<next], radix: 16) else { return nil }
            bytes.append(byte)
            index = next
        }
        return (8...maxGrant).contains(bytes.count) && bytes.first == 0x30 ? Data(bytes) : nil
    }

    /// The right without our rule, `k-of-n` dropped once only one rule remains; nil when ours isn't in it.
    public static func rightWithoutOurs(_ right: [String: Any]) -> [String: Any]? {
        guard let rules = right["rule"] as? [String], rules.contains(rule) else { return nil }
        var out = right
        let kept = rules.filter { $0 != rule }
        out["rule"] = kept
        if kept.count <= 1 { out.removeValue(forKey: "k-of-n") }
        return out
    }

    /// Whether a dangerous state holds with our rule in the right: its plug-in can't load (a missing or broken bundle
    /// makes macOS run a no-op that lets an empty password in), or the right beside other rules is no longer `k-of-n` 1
    /// (another app rewrote it), so every rule must pass and his password alone would no longer unlock.
    public static func isDangerous(right: [String: Any], isBundleSound: Bool) -> Bool {
        let rules = (right["rule"] as? [String]) ?? []
        guard rules.contains(rule) else { return false }
        return !isBundleSound || (rules.count > 1 && right["k-of-n"] as? Int != 1)
    }

    /// The exact bytes his phone signs and the plug-in verifies: `"life-unlock/2" || host (16) || nonce (32)`
    /// (`apps/mac/unlock/plugin.m`, the phone's `HostUnlock.messageOf`); nil on any other size.
    public static func messageOf(host: Data, nonce: Data) -> Data? {
        host.count == 16 && nonce.count == 32 ? Data("life-unlock/2".utf8) + host + nonce : nil
    }

    /// Whether `grant` is the trusted key's ECDSA P-256 signature over this Mac's challenge, as the plug-in checks it.
    /// `key` is the trusted key's 65 bytes (`04 || x || y`).
    public static func isGrantSigned(_ grant: Data, key: Data, host: Data, nonce: Data) -> Bool {
        let attributes: [CFString: Any] = [
            kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeyClass: kSecAttrKeyClassPublic,
        ]
        guard key.count == 65, let message = messageOf(host: host, nonce: nonce),
            let publicKey = SecKeyCreateWithData(key as CFData, attributes as CFDictionary, nil)
        else { return false }
        return SecKeyVerifySignature(
            publicKey, .ecdsaSignatureMessageX962SHA256, message as CFData, grant as CFData, nil)
    }

    /// Whether what has the focus is the lock screen's password field, empty and submittable. Any unknown is no: a
    /// wrong yes could count his half-typed password as a failed attempt, or act on "Reset Password".
    public static func isEmptyPasswordField(app: String, subrole: String?, length: Int?, actions: [String]) -> Bool {
        app == "/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow"
            && subrole == "AXSecureTextField" && length == 0 && actions.contains("AXConfirm")
    }

    /// Bytes as lower-case hex.
    public static func hexOf(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
}
