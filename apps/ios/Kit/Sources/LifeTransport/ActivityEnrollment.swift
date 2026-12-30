import CryptoKit
import Foundation
import MacLink
import LifeWire
import Synchronization

extension LifeEndpoint {
    var activityOrigin: String {
        let text = origin.absoluteString
        return text.hasSuffix("/") ? String(text.dropLast()) : text
    }

    var activityOwner: String {
        if let macLink { return macLink.mac + ":" + clientID }
        return "direct:" + activityOrigin + "|" + clientID
    }
}

/// Direct HTTPS can terminate at a proxy. Only the phone app has this QR proof, separate from OAuth and the widget.
struct ActivityEnrollment: Sendable {
    private struct Secret: Codable {
        let proof: Data
        var counter: Int64 = 0
    }

    private static let lock = Mutex(())
    static let device: Self = {
        guard let group = Bundle.main.object(forInfoDictionaryKey: "LifeActivityKeyGroup") as? String else {
            return Self(read: { _ in nil }, add: { _, _ in false }, write: { _, _ in false }, delete: { _ in })
        }
        let store = Keychain(appID: "activity-enrollment", accessGroup: group + "-enrollment")
        return Self(read: store.read, add: store.add, write: store.save, delete: store.delete)
    }()

    let read: @Sendable (String) -> String?
    let add: @Sendable (String, String) -> Bool
    let write: @Sendable (String, String) -> Bool
    let delete: @Sendable (String) -> Void

    private func persist(_ secret: Secret, account: String) throws {
        let text = String(decoding: try JSONEncoder().encode(secret), as: UTF8.self)
        guard write(text, account) else { throw MCPError.notPaired }
    }

    /// Retrying an interrupted confirmation of this grant must never reset its request counter.
    func confirm(_ proof: Data, for endpoint: LifeEndpoint) throws {
        try Task.checkCancellation()
        guard endpoint.macLink == nil, endpoint.origin.scheme == "https", proof.count == 32 else {
            throw MCPError.notPaired
        }
        try Self.lock.withLock { _ in
            let account = endpoint.activityOwner
            if let text = read(account) {
                guard try JSONDecoder().decode(Secret.self, from: Data(text.utf8)).proof == proof else {
                    throw MCPError.notPaired
                }
            } else {
                let text = String(decoding: try JSONEncoder().encode(Secret(proof: proof)), as: UTF8.self)
                guard add(text, account) else { throw MCPError.notPaired }
            }
        }
    }

    func forget(_ endpoint: LifeEndpoint) {
        guard endpoint.macLink == nil else { return }
        Self.lock.withLock { _ in delete(endpoint.activityOwner) }
    }

    func request(for endpoint: LifeEndpoint, method: String) throws -> ActivityExchange {
        try Task.checkCancellation()
        return try Self.lock.withLock { _ in
            let account = endpoint.activityOwner
            guard endpoint.macLink == nil, endpoint.origin.scheme == "https", let text = read(account) else {
                throw MCPError.notPaired
            }
            var secret = try JSONDecoder().decode(Secret.self, from: Data(text.utf8))
            guard secret.proof.count == 32, (0..<9_007_199_254_740_991).contains(secret.counter) else {
                throw MCPError.notPaired
            }
            secret.counter += 1
            try persist(secret, account: account)
            return ActivityExchange(endpoint: endpoint, method: method, counter: secret.counter, proof: secret.proof)
        }
    }
}

struct ActivityExchange {
    let endpoint: LifeEndpoint
    let method: String
    let counter: Int64
    let proof: Data

    struct Request: Codable { let counter: Int64; let box: Data }
    private struct Reply: Decodable { let box: Data }

    func aad(request: Data? = nil, status: Int = 0) throws -> Data {
        var fields: [Any] = ["activity-v1", method, endpoint.activityOrigin, endpoint.clientID, counter]
        if let request { fields += [request.base64EncodedString(), status] }
        return try JSONSerialization.data(withJSONObject: fields, options: .withoutEscapingSlashes)
    }

    func seal(_ body: Data) throws -> Request {
        let sealed = try AES.GCM.seal(body, using: SymmetricKey(data: proof), authenticating: aad())
        guard let box = sealed.combined else { throw MCPError.unreachable }
        return Request(counter: counter, box: box)
    }

    func open(_ body: Data, status: Int, request: Data) throws -> Data {
        let reply = try JSONDecoder().decode(Reply.self, from: body)
        let data = try AES.GCM.open(
            AES.GCM.SealedBox(combined: reply.box), using: SymmetricKey(data: proof),
            authenticating: aad(request: request, status: status))
        if (200..<300).contains(status) {
            let ack = try JSONDecoder().decode([String: Bool].self, from: data)
            guard ack[method == "PUT" ? "stored" : "cleared"] == true else { throw MCPError.unreachable }
        }
        return data
    }
}

extension TokenStore {
    /// Stage the new grant's proof before committing credentials. Failure leaves the previous grant intact.
    public func savePairing(_ credentials: LifeCredentials, scanned link: LifePairing) throws -> Bool {
        let previous = load()?.endpoint
        let endpoint = credentials.endpoint
        if let proof = link.activityProof {
            guard endpoint.origin == link.origin else { throw MCPError.notPaired }
            try ActivityEnrollment.device.confirm(proof, for: endpoint)
        }
        guard save(credentials) else {
            if link.activityProof != nil, previous != endpoint { ActivityEnrollment.device.forget(endpoint) }
            return false
        }
        if let previous, previous != endpoint { ActivityEnrollment.device.forget(previous) }
        return true
    }
}
