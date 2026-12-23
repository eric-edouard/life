import Foundation
import Security
import Testing
import UnlockRules

@Suite struct UnlockRulesTests {
    @Test func verbsTakeNoArgument() {
        #expect(UnlockRules.verbOf(["helper", "grant"]) == .grant)
        #expect(UnlockRules.verbOf(["helper", "grant", "x"]) == nil)
        #expect(UnlockRules.verbOf(["helper"]) == nil)
        #expect(UnlockRules.verbOf(["helper", "press"]) == nil)
        #expect(UnlockRules.verbOf(["helper", "enroll"]) == nil)
    }

    /// 23 Dec 2026: Return at the lock screen pressed "?" and opened "Reset Password".
    @Test func onlyTheLockScreensEmptyPasswordFieldIsSubmitted() {
        let lockScreen = "/System/Library/CoreServices/loginwindow.app/Contents/MacOS/loginwindow"
        func isField(
            _ app: String = lockScreen, _ subrole: String? = "AXSecureTextField", _ length: Int? = 0,
            _ actions: [String] = ["AXConfirm"]
        ) -> Bool {
            UnlockRules.isEmptyPasswordField(app: app, subrole: subrole, length: length, actions: actions)
        }
        #expect(isField())
        #expect(!isField("/Applications/Safari.app/Contents/MacOS/Safari"))
        #expect(!isField(lockScreen, nil))
        #expect(!isField(lockScreen, "AXSecureTextField", 3))
        #expect(!isField(lockScreen, "AXSecureTextField", nil))
        #expect(!isField(lockScreen, "AXSecureTextField", 0, ["AXPress"]))
    }

    @Test func grantIsOneSignatureInHex() {
        let hex = { (bytes: [UInt8]) in Data((UnlockRules.hexOf(Data(bytes)) + "\n").utf8) }
        #expect(UnlockRules.grantOf(hex([0x30] + [UInt8](repeating: 1, count: 70)))?.count == 71)
        #expect(UnlockRules.grantOf(hex([0x31] + [UInt8](repeating: 1, count: 70))) == nil)
        #expect(UnlockRules.grantOf(hex([0x30] + [UInt8](repeating: 1, count: 200))) == nil)
        #expect(UnlockRules.grantOf(Data("30zz".utf8)) == nil)
        #expect(UnlockRules.grantOf(Data()) == nil)
    }

    @Test func removalKeepsAppleAndOthers() throws {
        let right: [String: Any] = [
            "class": "rule", "k-of-n": 1, "rule": ["use-login-window-ui", "com.other.rule", "app.life.unlock"],
        ]
        let out = try #require(UnlockRules.rightWithoutOurs(right))
        #expect(out["rule"] as? [String] == ["use-login-window-ui", "com.other.rule"])
        #expect(out["k-of-n"] as? Int == 1)
        let alone = try #require(
            UnlockRules.rightWithoutOurs(["k-of-n": 1, "rule": ["use-login-window-ui", "app.life.unlock"]]))
        #expect(alone["rule"] as? [String] == ["use-login-window-ui"])
        #expect(alone["k-of-n"] == nil)
        #expect(UnlockRules.rightWithoutOurs(["rule": ["use-login-window-ui"]]) == nil)
    }

    @Test func installRefusesARightWithOtherRules() {
        #expect(UnlockRules.rightWithOurs(["rule": ["use-login-window-ui", "authenticate-admin"]]) == nil)
        #expect(UnlockRules.rightWithOurs(["rule": ["something-else"]]) == nil)
    }

    @Test func installAppendsOnceAfterApple() throws {
        let once = try #require(UnlockRules.rightWithOurs(["class": "rule", "rule": ["use-login-window-ui"]]))
        #expect(once["rule"] as? [String] == ["use-login-window-ui", "app.life.unlock"])
        #expect(once["k-of-n"] as? Int == 1)
        // A second install changes nothing, and removal brings Apple's right back.
        let twice = try #require(UnlockRules.rightWithOurs(once))
        #expect(twice["rule"] as? [String] == ["use-login-window-ui", "app.life.unlock"])
        let back = UnlockRules.rightWithoutOurs(twice)
        #expect(back?["rule"] as? [String] == ["use-login-window-ui"])
        #expect(back?["k-of-n"] == nil)
    }

    /// A right another app's plug-in already put in "any one rule allows" mode, as found on a real Mac.
    static var beside: [String: Any] {
        [
            "class": "rule", "comment": "The owner as well as any admin can unlock.", "k-of-n": 1, "shared": true,
            "rule": ["com.example.other.AuthorizationPlugin.remote", "use-login-window-ui"],
        ]
    }

    @Test func installGoesLastBesideAnotherPlugin() throws {
        let once = try #require(UnlockRules.rightWithOurs(Self.beside))
        #expect(
            once["rule"] as? [String]
                == ["com.example.other.AuthorizationPlugin.remote", "use-login-window-ui", "app.life.unlock"])
        #expect(once["k-of-n"] as? Int == 1)
        #expect(once["comment"] as? String == Self.beside["comment"] as? String)
        let twice = try #require(UnlockRules.rightWithOurs(once))
        #expect(twice["rule"] as? [String] == once["rule"] as? [String])
        let back = try #require(UnlockRules.rightWithoutOurs(twice))
        #expect(NSDictionary(dictionary: back).isEqual(to: Self.beside))
    }

    @Test func installRefusesAllMustPassOrNoPassword() {
        // All-must-pass with a foreign rule: `k-of-n` 1 would loosen it.
        #expect(UnlockRules.rightWithOurs(["rule": ["com.example.other.plugin", "use-login-window-ui"]]) == nil)
        #expect(
            UnlockRules.rightWithOurs(["k-of-n": 2, "rule": ["com.example.other.plugin", "use-login-window-ui"]])
                == nil)
        // Any-one mode without Apple's password rule.
        #expect(UnlockRules.rightWithOurs(["k-of-n": 1, "rule": ["com.example.other.plugin"]]) == nil)
        #expect(
            UnlockRules.rightWithOurs(["k-of-n": 1, "rule": ["com.example.other.plugin", "app.life.unlock"]]) == nil)
    }

    @Test func dangerousOnlyWithOurRuleAndABrokenBundle() {
        let ours: [String: Any] = ["k-of-n": 1, "rule": ["use-login-window-ui", "app.life.unlock"]]
        #expect(UnlockRules.isDangerous(right: ours, isBundleSound: false))
        #expect(!UnlockRules.isDangerous(right: ours, isBundleSound: true))
        #expect(!UnlockRules.isDangerous(right: ["rule": ["use-login-window-ui"]], isBundleSound: false))
    }

    @Test func dangerousWhenAllMustPassWithOurs() throws {
        let alone: [String: Any] = ["rule": ["use-login-window-ui", "app.life.unlock"]]
        #expect(UnlockRules.isDangerous(right: alone, isBundleSound: true))
        #expect(UnlockRules.rightWithoutOurs(alone)?["rule"] as? [String] == ["use-login-window-ui"])
        let allMustPass: [String: Any] = [
            "k-of-n": 2, "rule": ["com.example.other.plugin", "use-login-window-ui", "app.life.unlock"],
        ]
        #expect(UnlockRules.isDangerous(right: allMustPass, isBundleSound: true))
        var missing = allMustPass
        missing.removeValue(forKey: "k-of-n")
        #expect(UnlockRules.isDangerous(right: missing, isBundleSound: true))
        let fixed = try #require(UnlockRules.rightWithoutOurs(missing))
        #expect(fixed["rule"] as? [String] == ["com.example.other.plugin", "use-login-window-ui"])
        #expect(fixed["k-of-n"] == nil)
        // The installed shapes are not dangerous.
        let stock = try #require(UnlockRules.rightWithOurs(["rule": ["use-login-window-ui"]]))
        #expect(!UnlockRules.isDangerous(right: stock, isBundleSound: true))
        let installed = try #require(UnlockRules.rightWithOurs(Self.beside))
        #expect(!UnlockRules.isDangerous(right: installed, isBundleSound: true))
    }

    /// A software P-256 key standing in for his phone's Secure Enclave key: its 65-byte public key and a signer.
    static func phoneKey() throws -> (key: Data, sign: (Data) -> Data?) {
        let attributes: [CFString: Any] = [
            kSecAttrKeyType: kSecAttrKeyTypeECSECPrimeRandom, kSecAttrKeySizeInBits: 256,
        ]
        let secret = try #require(SecKeyCreateRandomKey(attributes as CFDictionary, nil))
        let pub = try #require(SecKeyCopyPublicKey(secret).flatMap { SecKeyCopyExternalRepresentation($0, nil) })
        return (
            pub as Data,
            { message in
                SecKeyCreateSignature(secret, .ecdsaSignatureMessageX962SHA256, message as CFData, nil) as Data?
            }
        )
    }

    @Test func messageIsWhatThePhoneSigns() throws {
        let host = Data(repeating: 1, count: 16), nonce = Data(repeating: 2, count: 32)
        let message = try #require(UnlockRules.messageOf(host: host, nonce: nonce))
        #expect(message == Data("life-unlock/2".utf8) + host + nonce)
        #expect(UnlockRules.messageOf(host: Data(repeating: 1, count: 15), nonce: nonce) == nil)
        #expect(UnlockRules.messageOf(host: host, nonce: Data(repeating: 2, count: 31)) == nil)
    }

    @Test func onlyTheTrustedKeysGrantOverThisChallengePasses() throws {
        let host = Data(repeating: 1, count: 16), nonce = Data(repeating: 2, count: 32)
        let phone = try Self.phoneKey(), other = try Self.phoneKey()
        let message = try #require(UnlockRules.messageOf(host: host, nonce: nonce))
        let grant = try #require(phone.sign(message))
        #expect(UnlockRules.isGrantSigned(grant, key: phone.key, host: host, nonce: nonce))
        // Junk DER, another key, another nonce, another host.
        let junk = Data([0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x01])
        #expect(!UnlockRules.isGrantSigned(junk, key: phone.key, host: host, nonce: nonce))
        #expect(!UnlockRules.isGrantSigned(try #require(other.sign(message)), key: phone.key, host: host, nonce: nonce))
        #expect(!UnlockRules.isGrantSigned(grant, key: phone.key, host: host, nonce: Data(repeating: 3, count: 32)))
        #expect(!UnlockRules.isGrantSigned(grant, key: phone.key, host: Data(repeating: 4, count: 16), nonce: nonce))
        // A trusted key of the wrong size.
        #expect(!UnlockRules.isGrantSigned(grant, key: phone.key.prefix(64), host: host, nonce: nonce))
    }
}
