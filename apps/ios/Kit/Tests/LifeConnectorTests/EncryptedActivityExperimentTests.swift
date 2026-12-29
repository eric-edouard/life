import CryptoKit
import Foundation
import Glance
import Testing

/// Offline interoperability only. The key and nonce belong to one public test vector.
struct EncryptedActivityExperimentTests {
    @Test func typedAnswerReachesPresentation() throws {
        let url = LifeActivityPushContractTests.fixture.deletingLastPathComponent()
            .appending(path: "activity-test-vector.txt")
        let bytes = try #require(
            Data(
                base64Encoded: String(contentsOf: url, encoding: .utf8)
                    .trimmingCharacters(in: .whitespacesAndNewlines)))
        let box = try AES.GCM.SealedBox(combined: bytes)
        let key = SymmetricKey(data: Data(repeating: 2, count: 32))
        let clear = try AES.GCM.open(box, using: key, authenticating: Data("1|7|end|3".utf8))
        let state = try JSONDecoder().decode(LifeActivityState.self, from: clear)
        #expect(state.id == UUID(uuidString: "0B8F6A52-5D0E-4C1A-9E1F-1C3A2B4D5E6F"))
        #expect(LifeActivityPresentation(state).answer == "Booked for Friday.")
        #expect(throws: (any Error).self) {
            try AES.GCM.open(box, using: key, authenticating: Data("1|7|start|3".utf8))
        }
    }
}
