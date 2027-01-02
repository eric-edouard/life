import Foundation

/// What the relay says of a name he typed (`POST /web-address` `{"op":"check"}`, `apps/server/src/host/http/web-address.ts`);
/// a malformed one never leaves the Mac.
public enum WebAddressCheck: Decodable, Sendable, Equatable {
    /// Why a name is refused (`BlockedReason`, `apps/web-relay/names.ts`): a sign-in or bank look-alike, another company's
    /// name, or one the relay keeps.
    public enum Blocked: String, Decodable, Sendable {
        case signIn = "sign-in"
        case company
        case reserved
        case unknown

        public init(from decoder: any Decoder) throws {
            self = Blocked(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .unknown
        }
    }

    case free
    case taken(suggestions: [String])
    case retired
    case blocked(Blocked)
    case malformed

    private enum Key: String, CodingKey { case status, suggestions, reason }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        switch try c.decode(String.self, forKey: .status) {
        case "free": self = .free
        case "taken": self = .taken(suggestions: try c.decodeIfPresent([String].self, forKey: .suggestions) ?? [])
        case "retired": self = .retired
        case "blocked": self = .blocked(try c.decodeIfPresent(Blocked.self, forKey: .reason) ?? .unknown)
        case "malformed": self = .malformed
        default: throw DecodingError.dataCorruptedError(forKey: .status, in: c, debugDescription: "unknown status")
        }
    }
}

/// One line of a pick (`POST /web-address` `{"op":"pick"}`, newline-delimited JSON): a stage as it passes, then its
/// answer: the address, a wait for the phone's proof of the install (the sign-up then runs by itself), the relay's
/// refusal, or an error.
public enum WebAddressPickLine: Decodable, Sendable, Equatable {
    public enum Stage: String, Decodable, Sendable { case name, certificate, reachable }

    case stage(Stage)
    case done(address: String)
    case waiting
    case refused(why: String)
    case error(String)

    private enum Key: String, CodingKey { case stage, done, waiting, refused, error }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        if let stage = try c.decodeIfPresent(Stage.self, forKey: .stage) {
            self = .stage(stage)
        } else if let address = try c.decodeIfPresent(String.self, forKey: .done) {
            self = .done(address: address)
        } else if c.contains(.waiting) {
            self = .waiting
        } else if let why = try c.decodeIfPresent(String.self, forKey: .refused) {
            self = .refused(why: why)
        } else {
            self = .error(try c.decodeIfPresent(String.self, forKey: .error) ?? "")
        }
    }
}

/// `GET /web-address`, the part setup reads: the address once there is one, else the name the sign-up will ask for (his
/// pick, or the random one kept for this Mac).
public struct WebAddressStatus: Decodable, Sendable {
    public let address: String?
    /// Whether this random address can still be renamed once (`changeAddress`).
    public let canChange: Bool?
    /// The name he picked that waits on the phone; nil while the name is the random one.
    public let customPick: String?
    /// When its certificate ends; nil while it has none (the address is kept before its certificate comes).
    public let expires: String?
    public let name: String?
    /// A one-time rename currently finishing on the relay/certificate.
    public let pendingName: String?
    public let refused: String?
    /// The last certificate renewal failure, if any; cleared once a valid certificate is installed.
    public let renewFailed: String?

    /// When the certificate ends, if `expires` is a valid ISO-8601 timestamp.
    public var expiresAt: Date? { Self.parseExpires(expires) }

    /// Whether the certificate's end time has passed at `now`.
    public func isExpired(asOf now: Date = Date()) -> Bool {
        guard let expiresAt else { return false }
        return expiresAt <= now
    }

    /// The address once it has a valid, unexpired certificate at `now`, so it answers from outside; nil before or once expired.
    public func readyAddress(asOf now: Date = Date()) -> String? {
        guard let address, !address.isEmpty, let expiresAt, expiresAt > now else { return nil }
        return address
    }

    /// The address once it has a valid, unexpired certificate, so it answers from outside; nil before or once expired.
    public var readyAddress: String? { readyAddress(asOf: Date()) }

    private static func parseExpires(_ value: String?) -> Date? {
        guard let value, !value.isEmpty else { return nil }
        let withFractional = ISO8601DateFormatter()
        withFractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withFractional.date(from: value) { return date }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: value)
    }
}

/// A name as he types it into the address: lowercase, a space becomes a hyphen, anything else a name can't hold is
/// dropped, 30 characters at most. The name's rules (length, hyphens at the ends) stay the relay's.
public enum WebAddressName {
    public static func typed(_ raw: String) -> String {
        String(
            raw.lowercased().replacing(/\s+/, with: "-")
                .filter { ("a"..."z").contains($0) || ("0"..."9").contains($0) || $0 == "-" }
                .prefix(30))
    }
}

extension Status {
    /// This Mac's web address, or the name it will ask for: nil while the gateway doesn't answer.
    public func webAddress() async -> WebAddressStatus? {
        let result: Result<WebAddressStatus, HelperReadFailure> = await readResult("web-address")
        switch result {
        case .success(let value): return value;
        case .failure: return nil
        }
    }

    /// What the relay says of `name`: nil while the gateway or the relay doesn't answer.
    public func checkWebAddress(_ name: String) async -> WebAddressCheck? {
        var answer: WebAddressCheck?
        await askWebAddress(["op": "check", "name": name], timeout: 15) {
            do { answer = try HelperRead.decode(WebAddressCheck.self, from: $0) } catch { answer = nil }
        }
        return answer
    }

    /// Picks `name` (nil: the name the status shows), passing each line as it comes; its last is the answer. A gateway that
    /// doesn't answer passes one `error`.
    public func pickWebAddress(_ name: String?, _ line: @escaping @MainActor (WebAddressPickLine) -> Void) async {
        var ask = ["op": "pick"]
        ask["name"] = name
        let answered = await askWebAddress(ask, timeout: 180) { data in
            let parsed: WebAddressPickLine
            do { parsed = try HelperRead.decode(WebAddressPickLine.self, from: data) } catch { return }
            await line(parsed)
        }
        if !answered { await line(.error("Life’s gateway didn’t answer.")) }
    }

    /// Renames an already-provisioned random address once (`POST /web-address` `{"op":"change","name":…}`), streaming
    /// lines until `.done`, `.refused`, or `.error`.
    @preconcurrency
    public func changeWebAddress(_ name: String, _ line: @escaping @MainActor (WebAddressPickLine) -> Void) async {
        let answered = await askWebAddress(["op": "change", "name": name], timeout: 180) { data in
            let parsed: WebAddressPickLine
            do { parsed = try HelperRead.decode(WebAddressPickLine.self, from: data) } catch { return }
            await line(parsed)
        }
        if !answered { await line(.error("Life’s gateway didn’t answer.")) }
    }

    /// One setup ask, its answer's lines as they stream: false when nothing came back. A pick waits on the certificate
    /// (well under a minute, with room); a check only on the relay.
    @discardableResult
    private func askWebAddress(
        _ ask: [String: String], timeout: TimeInterval, _ each: (Data) async -> Void
    ) async -> Bool {
        guard let endpoint = URL(string: url + "web-address") else { HelperRead.log(URLError(.badURL)); return false }
        var req = URLRequest(url: endpoint)
        req.httpMethod = "POST"
        req.timeoutInterval = timeout
        req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        var any = false
        do {
            req.httpBody = try JSONEncoder().encode(ask)
            let (bytes, res) = try await URLSession.shared.bytes(for: req)
            guard (res as? HTTPURLResponse)?.statusCode == 200 else {
                HelperRead.log(HelperReadFailure.http((res as? HTTPURLResponse)?.statusCode ?? 0)); return false
            }
            for try await text in bytes.lines where !text.isEmpty {
                any = true
                await each(Data(text.utf8))
            }
        } catch { HelperRead.log(error); return any }
        return any
    }
}
