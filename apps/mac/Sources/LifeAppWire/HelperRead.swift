import Foundation
import Wire
import os

/// A failed read, separate from the last answer. Diagnostic output never becomes a status reason.
public enum HelperReadFailure: Error, Equatable, Sendable {
    case start, exited, decode, unreachable, http(Int)

    public var reason: String {
        switch self {
        case .start: "Life couldn't start."
        case .exited: "Life stopped unexpectedly."
        case .decode: "Life couldn't read its status."
        case .unreachable: "Life on this Mac isn't answering yet."
        case .http: "Life couldn't read its connection status."
        }
    }
}

/// The Mac's one decoder for helper answers and encoder for command input.
public enum HelperRead {
    public static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do { return try JSONDecoder.wire.decode(type, from: data) } catch { log(error); throw error }
    }

    public static func parse<T: Decodable>(_ type: T.Type, code: Int32, out: String) -> Result<T, HelperReadFailure> {
        if let failure = failure(code: code) { return .failure(failure) }
        do { return .success(try decode(type, from: Data(out.utf8))) } catch { return .failure(.decode) }
    }

    public static func failure(code: Int32) -> HelperReadFailure? {
        code == 0 ? nil : code == -1 ? .start : .exited
    }

    public static func json(_ value: some Encodable) throws -> String {
        do { return String(decoding: try JSONEncoder().encode(value), as: UTF8.self) } catch { log(error); throw error }
    }
    /// Error details stay private to the system log; helper payloads and arguments are never logged.
    public static func log(_ error: any Error) {
        Logger(subsystem: "app.life", category: "helper").error(
            "Helper failure: \(String(describing: error), privacy: .private)")
    }
}
