import Foundation

public struct PersonPictures: Decodable, Sendable {
    public struct Picture: Decodable, Sendable {
        public let id: String
        public let data: Data
    }
    public let pictures: [Picture]
}
