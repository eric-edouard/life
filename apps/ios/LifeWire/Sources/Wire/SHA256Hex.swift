import CryptoKit
import Foundation

/// SHA-256 of `data`, lowercase hex: the one writer of a digest's text.
public func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}
