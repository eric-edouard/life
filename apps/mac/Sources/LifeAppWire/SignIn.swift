import Foundation
import LifeWire

// One local messaging network sign-in, as `POST /network/sign-in` on `LOCAL_PORT` takes and answers it
// (`apps/server/src/host/bridges/network-sign-in.ts`): shares LifeWire's `BridgeSignInRequest` and `BridgeSignInReply`.

/// Errors surfaced by `POST /network/sign-in` on the Mac helper.
public enum NetworkSignInError: Error {
    case refused(String)
    case unreachable
}

/// Local Mac sign-in request wire type, shared with iPhone reconnect via `LifeWire`.
public typealias SignInRequest = BridgeSignInRequest
/// Local Mac sign-in reply wire type, shared with iPhone reconnect via `LifeWire`.
public typealias SignInReply = BridgeSignInReply

private struct SignInWireReply: Decodable {
    let status: String
    let step: BridgeSignInStep?
}

extension BridgeSignInReply {
    /// Parses a JSON response body from `POST /network/sign-in`.
    public static func parsed(_ data: Data) throws -> Self {
        let wire: SignInWireReply = try JSONDecoder().decode(SignInWireReply.self, from: data)
        switch (wire.status, wire.step) {
        case ("step", let step?): return .step(step)
        case ("waiting", _): return .waiting
        case ("done", _): return .done
        default: throw NetworkSignInError.refused("Life's sign-in response couldn't be read.")
        }
    }
}
