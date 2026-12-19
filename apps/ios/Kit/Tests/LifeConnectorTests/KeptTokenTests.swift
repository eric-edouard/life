import Testing

@testable import ServerAPI

// Regression case `token-read-overflows-concurrency-stack`: every report delivery read the device token from the
// Keychain, a synchronous call to securityd from a Swift concurrency thread, and the phone crashed in it about hourly
// (stack guard page in `mach_msg2_internal`). The token is read from the Keychain once, then kept in memory. A loader
// that counts stands in for the Keychain: a test never touches the login Keychain.
@Test func theTokenIsReadFromTheKeychainOnceThenKept() {
    let kept = KeptToken()
    var loads = 0
    for _ in 0..<50 {
        let token = kept.read {
            loads += 1
            return "token-a"
        }
        #expect(token == "token-a")
    }
    #expect(loads == 1)
}

@Test func aMissIsNotKeptSoTheTokenIsFoundAfterTheFirstUnlock() {
    let kept = KeptToken()
    #expect(kept.read { nil } == nil)
    #expect(kept.read { "token-a" } == "token-a")
    #expect(kept.read { nil } == "token-a")
}

@Test func aNewPairingReplacesTheKeptTokenAndForgettingDropsIt() {
    let kept = KeptToken()
    #expect(kept.read { "token-a" } == "token-a")
    kept.keep("token-b")
    #expect(kept.read { "token-a" } == "token-b")
    kept.forget()
    #expect(kept.read { nil } == nil)
}
