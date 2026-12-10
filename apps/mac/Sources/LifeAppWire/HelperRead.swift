import Foundation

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
        try JSONDecoder.life().decode(type, from: data)
    }

    public static func parse<T: Decodable>(_ type: T.Type, code: Int32, out: String) -> Result<T, HelperReadFailure> {
        guard code == 0 else { return .failure(code == -1 ? .start : .exited) }
        do { return .success(try decode(type, from: Data(out.utf8))) } catch { return .failure(.decode) }
    }

    public static func json(_ value: some Encodable) throws -> String {
        String(decoding: try JSONEncoder().encode(value), as: UTF8.self)
    }
    public static func settings(_ code: Int32, _ out: String) -> Result<SetupSettings, HelperReadFailure> {
        parse(SetupSettings.self, code: code, out: out)
    }
    public static func backup(_ code: Int32, _ out: String) -> Result<BackupCheck, HelperReadFailure> {
        parse(BackupCheck.self, code: code, out: out)
    }
    public static func voice(_ code: Int32, _ out: String) -> Result<VoiceStatus, HelperReadFailure> {
        parse(VoiceStatus.self, code: code, out: out)
    }
    public static func folders(_ code: Int32, _ out: String) -> Result<[CloudFolder], HelperReadFailure> {
        parse([CloudFolder].self, code: code, out: out)
    }
}
