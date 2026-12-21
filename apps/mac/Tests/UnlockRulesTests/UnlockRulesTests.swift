import Foundation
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
}
