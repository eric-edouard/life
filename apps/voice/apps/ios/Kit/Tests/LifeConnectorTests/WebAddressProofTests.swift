import Foundation
import Testing

@testable import LifeConnector

@Test func clientDataHashIsTheRelays() throws {
    let asked = WebAddressProof.Challenge(
        challenge: "AAECAw==", macId: "0f1e2d", accountUri: "https://acme-v02.api.letsencrypt.org/acme/acct/42")
    // `clientDataHashOf` in apps/web-relay/app-attest.ts, over the same three parts.
    let hex = try #require(asked.clientDataHash).map { String(format: "%02x", $0) }.joined()
    #expect(hex == "9be290604291a5c06ebf3685e3633dc48cfc7260e3a837c72d4c818f03b7c1ba")
    #expect(WebAddressProof.Challenge(challenge: "not base64!", macId: "", accountUri: "").clientDataHash == nil)
}

@Test func theMacsAnswersRead() {
    let answer = { (json: String) in WebAddressProof.Answer(Data(json.utf8)) }
    #expect(answer(#"{"done":"https://ada.hostedbyme.app"}"#) == .done)
    #expect(
        answer(#"{"challenge":"AAECAw==","macId":"0f","accountUri":"https://acme.test/1"}"#)
            == .prove(.init(challenge: "AAECAw==", macId: "0f", accountUri: "https://acme.test/1")))
    #expect(answer(#"{"waiting":"the phone's proof"}"#) == .later)
    #expect(answer(#"{"refused":"stale challenge"}"#) == .later)
}

@Test func theProofIsBase64() throws {
    let proof = WebAddressProof.Proof(attestation: Data([1, 2, 3]), keyId: "a2V5", challenge: "AAECAw==")
    let sent = try JSONDecoder().decode([String: String].self, from: JSONEncoder().encode(proof))
    #expect(sent == ["attestation": "AQID", "keyId": "a2V5", "challenge": "AAECAw=="])
}
