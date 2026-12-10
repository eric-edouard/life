import Foundation

extension Setup {
    public var youAnswer: String? { name.trimmed.isEmpty ? nil : "That’s me" }
}
