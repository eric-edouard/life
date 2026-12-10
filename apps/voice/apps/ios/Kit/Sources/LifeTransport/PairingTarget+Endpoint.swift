import LifeWire
import Foundation

extension PairingTarget {
    public init(_ endpoint: LifeEndpoint) {
        self.init(origin: endpoint.origin, clientID: endpoint.clientID)
    }

    /// True when this target admits `endpoint`.
    public func admits(_ endpoint: LifeEndpoint) -> Bool {
        admits(origin: endpoint.origin, clientID: endpoint.clientID)
    }
}
