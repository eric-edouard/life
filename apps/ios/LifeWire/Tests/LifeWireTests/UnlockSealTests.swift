import CryptoKit
import Foundation
import Testing

@testable import LifeWire

@Test func aSealedPasswordOpensOnlyWithTheTrysOwnKey() throws {
    let key = Curve25519.KeyAgreement.PrivateKey()
    let other = Curve25519.KeyAgreement.PrivateKey()
    for password in ["made-up", "Épreuve ñ ß 42€ é œ", String(repeating: "x", count: UnlockSeal.longestPassword)] {
        let sealed = try UnlockSeal.seal(password, to: key.publicKey.rawRepresentation)
        #expect(sealed.count == UnlockSeal.sealedBytes)
        #expect(try UnlockSeal.open(sealed, with: key) == password)
        // Another helper, or another Mac, has another key.
        #expect(throws: (any Error).self) { try UnlockSeal.open(sealed, with: other) }
        #expect(throws: (any Error).self) { try UnlockSeal.open(sealed.dropLast(), with: key) }
    }
}

@Test func aPasswordTooLongOrEmptyIsNeverSealed() {
    let key = Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation
    #expect(!UnlockSeal.fits(""))
    #expect(!UnlockSeal.fits(String(repeating: "é", count: 128)))
    #expect(throws: UnlockSeal.Failure.self) { try UnlockSeal.seal(String(repeating: "x", count: 256), to: key) }
}
