import Foundation
import Wire

/// The code that pairs a new phone, as this phone draws it (`POST /phone/new-phone-code`): the whole `life://pair` link,
/// one use, and when it ends. Never stored, logged or copied.
public struct NewPhoneCode: Decodable, Equatable, Sendable {
    public let link: String
    public let expiresAt: Date

    public static func parsed(_ data: Data) throws -> Self { try JSONDecoder.wire.decode(Self.self, from: data) }
}
