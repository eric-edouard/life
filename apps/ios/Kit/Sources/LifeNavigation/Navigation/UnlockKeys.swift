/// Which of this iPhone's keys to keep and which one signs, by their short codes, oldest first (pure). The computer can
/// come to trust any key it was ever sent, so a key goes only once the computer can no longer want it.
public enum UnlockKeys {
    /// What stays when a new key is added after them: what the computer trusts, and what it could still agree to.
    public static func kept(_ codes: [String], trusted: String?, pending: String?) -> [String] {
        codes.filter { $0 == trusted || $0 == pending }
    }

    /// What stays once the computer is seen to trust one of them: that one and the newer ones.
    public static func current(_ codes: [String], trusted: String?) -> [String] {
        codes.firstIndex { $0 == trusted }.map { Array(codes[$0...]) } ?? codes
    }

    /// The one the computer will accept; nil: none of them, so Face ID would be asked for nothing.
    public static func signer(_ codes: [String], trusted: String?) -> String? { codes.last { $0 == trusted } }
}
