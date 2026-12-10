import Foundation

extension Setup {
    public var youAnswer: String? { name.trimmed.isEmpty || hasInvalidPhone ? nil : "That’s me" }
}
