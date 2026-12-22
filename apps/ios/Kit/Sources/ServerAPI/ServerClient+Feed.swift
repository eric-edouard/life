import Foundation
import Library
import Wire

internal struct FeedStateKey: CodingKey {
    internal var stringValue: String
    internal var intValue: Int? { nil }

    internal init(_ name: String) { self.stringValue = name }
    internal init?(stringValue: String) { self.stringValue = stringValue }
    internal init?(intValue _: Int) { nil }
}

extension ServerClient {
    /// Whether the Mac can run language-model calls on the owner's subscription, and why not.
    public struct MacLLM: Sendable, Decodable, Equatable {
        public enum Reason: String, Sendable, UnknownTolerant {
            /// The Mac's login is missing or expired.
            case auth
            /// The subscription's usage limit is reached until it resets.
            case limit
            case unknown
        }

        public var able: Bool
        public var reason: Reason?
    }

    /// The feed's single values from the last complete pull (`LibraryStore.feedState`).
    public struct FeedState: Sendable, Equatable, Decodable {
        public struct Mac: Sendable, Equatable, Decodable {
            public var llm: MacLLM?
        }

        public var mac: Mac?
        /// Whether the voice server currently holds a push token for this phone; false after APNs drops a dead token.
        public var pushTokenRegistered: Bool
        public var switches: Switches?
        /// The owner's words for transcription (people's names are the server's own).
        public var vocabulary: [String]?
        /// When the last complete pull ended; `nil` before the first.
        public var pulledAt: Date?

        public init(
            mac: Mac? = nil, pushTokenRegistered: Bool = true, switches: Switches? = nil,
            vocabulary: [String]? = nil, pulledAt: Date? = nil
        ) {
            self.mac = mac
            self.pushTokenRegistered = pushTokenRegistered
            self.switches = switches
            self.vocabulary = vocabulary
            self.pulledAt = pulledAt
        }

        public init(from decoder: any Decoder) throws {
            let values: KeyedDecodingContainer<FeedStateKey> = try decoder.container(keyedBy: FeedStateKey.self)
            mac = try values.decodeIfPresent(Mac.self, forKey: FeedStateKey("mac"))
            pushTokenRegistered =
                try values.decodeIfPresent(Bool.self, forKey: FeedStateKey("pushTokenRegistered")) ?? true
            switches = try values.decodeIfPresent(Switches.self, forKey: FeedStateKey("switches"))
            vocabulary = try values.decodeIfPresent([String].self, forKey: FeedStateKey("vocabulary"))
            pulledAt = try values.decodeIfPresent(Date.self, forKey: FeedStateKey("pulledAt"))
        }
    }
}

extension LibraryStore {
    /// The feed's single values; empty before the first pull.
    public func feed() throws -> ServerClient.FeedState {
        guard let data = try feedState() else { return ServerClient.FeedState() }
        return try JSONDecoder.wire.decode(ServerClient.FeedState.self, from: data)
    }
}

extension ServerClient {
    /// One page of the feed after `cursor` (from the start without one), raw for `LibraryStore.apply`. `wait`:
    /// seconds the server may hold the request while nothing is newer. The cursor always goes: without it the server
    /// answers in its form from before the cutover.
    public func feed(since cursor: String?, wait: Int = 0) async throws -> Data {
        var request: URLRequest = try request("changes")
        request.url?.append(queryItems: [
            URLQueryItem(name: "since", value: cursor ?? "0"), URLQueryItem(name: "wait", value: "\(wait)"),
        ])
        if wait > 0 { request.timeoutInterval = TimeInterval(wait + 30) }
        return try await send(request)
    }
}
