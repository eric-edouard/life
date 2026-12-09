import DeviceCheck
import Foundation
import LifeConnector

extension LifeStore {
    /// The pairings whose Mac has its web address: never asked again.
    private static let webAddressDone = "webAddressDone"

    /// Proves this install to the paired Mac with App Attest, so it gets its web address (`WebAddressProof`). Silent:
    /// anything short of `done` waits for the next open.
    func proveWebAddress() async {
        let service = DCAppAttestService.shared
        guard let life = pairedLife, service.isSupported else { return }
        let pairing = "\(life.origin.absoluteString) \(life.clientID ?? "")"
        let defaults = UserDefaults.standard
        guard !(defaults.stringArray(forKey: Self.webAddressDone) ?? []).contains(pairing) else { return }
        var answer = try? await api.webAddressProof(nil, at: life.origin, clientID: life.clientID)
        if case .prove(let asked) = answer, let hash = asked.clientDataHash,
            let keyId = try? await service.generateKey(),
            let attestation = try? await service.attestKey(keyId, clientDataHash: hash)
        {
            let proof = WebAddressProof.Proof(attestation: attestation, keyId: keyId, challenge: asked.challenge)
            answer = try? await api.webAddressProof(proof, at: life.origin, clientID: life.clientID)
        }
        guard answer == .done else { return }
        defaults.set((defaults.stringArray(forKey: Self.webAddressDone) ?? []) + [pairing], forKey: Self.webAddressDone)
    }
}
