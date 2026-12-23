import Foundation

/// Which of this iPhone's keys to keep and which one signs, by their short codes, oldest first (pure). The computer can
/// come to trust any key it was ever sent, so a key goes only once the computer can no longer want it.
public enum UnlockKeys {
    /// How many keys newer than the trusted one stay: a password prompt opened for an earlier one can still be answered
    /// after Set up again was tapped again.
    static let newer = 4

    /// What stays when a new key is added after them: what the computer trusts, and what it could still agree to.
    public static func kept(_ codes: [String], trusted: String?, pending: String?) -> [String] {
        let recent = codes.drop { $0 != trusted && codes.contains(trusted ?? "") }.filter { $0 != trusted }
            .suffix(newer)
        return codes.filter { $0 == trusted || $0 == pending || recent.contains($0) }
    }

    /// What stays once the computer is seen to trust one of them: that one and the newer ones.
    public static func current(_ codes: [String], trusted: String?) -> [String] {
        codes.firstIndex { $0 == trusted }.map { Array(codes[$0...]) } ?? codes
    }

    /// The one the computer will accept; nil: none of them, so Face ID would be asked for nothing.
    public static func signer(_ codes: [String], trusted: String?) -> String? { codes.last { $0 == trusted } }

    /// Whether what the computer trusts was read just now, so Face ID needs no read before it.
    public static func isFresh(readAt: Date?, now: Date) -> Bool {
        readAt.map { (0..<freshFor).contains(now.timeIntervalSince($0)) } ?? false
    }

    private static let freshFor: TimeInterval = 30

    /// The keys as this iPhone stores them, a line each.
    public static func stored(_ keys: [Data]) -> String {
        keys.map { $0.base64EncodedString() }.joined(separator: "\n")
    }

    /// The keys in what is stored; a line that isn't one is left out, never the others with it.
    public static func keys(in stored: String) -> [Data] {
        stored.split(separator: "\n").compactMap { Data(base64Encoded: String($0)) }
    }
}
