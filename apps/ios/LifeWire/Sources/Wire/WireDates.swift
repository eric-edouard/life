import Foundation

extension FormatStyle where Self == Date.ISO8601FormatStyle {
    /// Dates on the wire: ISO 8601 with milliseconds, as the server writes them.
    public static var wire: Self { Date.ISO8601FormatStyle(includingFractionalSeconds: true) }
}

extension Date {
    /// A wire date: ISO 8601, with milliseconds or without, rounded to the millisecond.
    public init?(wire text: String) {
        guard let date = (try? Date.ISO8601FormatStyle.wire.parse(text)) ?? (try? Date.ISO8601FormatStyle().parse(text))
        else { return nil }
        self.init(timeIntervalSince1970: (date.timeIntervalSince1970 * 1000).rounded() / 1000)
    }
}

extension JSONDecoder {
    /// Every server answer's dates (`Date(wire:)`).
    public static let wire = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            guard let date = Date(wire: text) else {
                throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: text))
            }
            return date
        }
        return decoder
    }()

    /// A fresh decoder with Foundation defaults, for persisted JSON and caller-specific strategies.
    public static func json(keyDecodingStrategy: KeyDecodingStrategy = .useDefaultKeys) -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = keyDecodingStrategy
        return decoder
    }
}
