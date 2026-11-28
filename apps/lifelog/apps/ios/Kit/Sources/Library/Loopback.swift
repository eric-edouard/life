import Foundation

/// The hosts that are this device's own loopback, where a plain HTTP origin is allowed: a demo Life on the Mac, read by
/// the simulator, whose words never leave the machine. Every other origin must be HTTPS, since a token travels in it.
public enum LoopbackHost {
    public static let all: Set<String?> = ["127.0.0.1", "localhost"]

    /// Whether `url` is an origin a pairing may name: HTTPS anywhere, plain HTTP only on this device's loopback.
    public static func allows(_ url: URL) -> Bool {
        url.scheme == "https" || (url.scheme == "http" && all.contains(url.host()))
    }
}
