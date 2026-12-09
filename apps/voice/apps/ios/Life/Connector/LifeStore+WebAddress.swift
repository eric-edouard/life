import DeviceCheck
import Foundation
import LifeConnector

extension LifeStore {
    /// The pairings whose Mac has its web address: never asked again.
    private static let webAddressDone = "webAddressDone"
    /// When a proof last went without `done`: the next waits a day, so a refusal never calls Apple on every open.
    private static let webAddressTried = "webAddressTried"

    /// Proves this install to the paired Mac with App Attest, so it gets its web address (`WebAddressProof`). Silent:
    /// anything short of `done` waits for the next open.
    func proveWebAddress() async {
        #if DEV_VARIANT
            // Its bundle id has no App Attest and isn't the app the relay takes.
            return
        #else
        let service = DCAppAttestService.shared
        guard let life = pairedLife, service.isSupported else { return }
        let pairing = "\(life.origin.absoluteString) \(life.clientID ?? "")"
        let defaults = UserDefaults.standard
        guard !(defaults.stringArray(forKey: Self.webAddressDone) ?? []).contains(pairing) else { return }
        let tried = defaults.object(forKey: Self.webAddressTried) as? Date ?? .distantPast
        guard Date.now.timeIntervalSince(tried) > 86_400 else { return }
        var answer = try? await api.webAddressProof(nil, at: life.origin, clientID: life.clientID)
        if case .prove(let asked) = answer, let hash = asked.clientDataHash,
            let keyId = try? await service.generateKey(),
            let attestation = try? await service.attestKey(keyId, clientDataHash: hash)
        {
            let proof = WebAddressProof.Proof(attestation: attestation, keyId: keyId, challenge: asked.challenge)
            answer = try? await api.webAddressProof(proof, at: life.origin, clientID: life.clientID)
            if answer != .done { defaults.set(Date.now, forKey: Self.webAddressTried) }
        }
        guard answer == .done else { return }
        defaults.set((defaults.stringArray(forKey: Self.webAddressDone) ?? []) + [pairing], forKey: Self.webAddressDone)
        #endif
    }
}
