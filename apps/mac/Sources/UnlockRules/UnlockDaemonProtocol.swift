import Darwin
import Foundation

/// Shared constants for the root Unlock LaunchDaemon (`SMAppService.daemon`, embedded in `Life.app`).
public enum UnlockDaemonConstants {
    public static let plistName = "com.ericedouard.life.unlock.daemon.plist"
    public static let label = "com.ericedouard.life.unlock.daemon"
    public static let socketDirectory = "/var/run/life-unlock"
    public static let socketPath = "/var/run/life-unlock/unlock.sock"
    public static let maxLineBytes = 1024
    public static let ioTimeoutSeconds = 2
}

/// The only two HID actions the root daemon ever performs — never text or password bytes.
public enum UnlockDaemonAction: String, Sendable, Equatable {
    case reveal
    case pressReturn = "return"
}

/// Pure protocol, peer-authorization, socket-directory, and binary-swap rules shared by `life-unlock` and unit tests.
public enum UnlockDaemonProtocol {
    public struct BinaryIdentity: Equatable, Sendable {
        public let device: dev_t
        public let inode: ino_t

        public init(device: dev_t, inode: ino_t) {
            self.device = device
            self.inode = inode
        }

        public static func capture(atPath path: String) -> BinaryIdentity? {
            guard !path.isEmpty else { return nil }
            var st = stat()
            guard stat(path, &st) == 0 else { return nil }
            return BinaryIdentity(device: st.st_dev, inode: st.st_ino)
        }
    }

    public static func encodeRequest(_ action: UnlockDaemonAction) -> Data {
        Data("{\"action\":\"\(action.rawValue)\"}\n".utf8)
    }

    public static func encodeReply(ok: Bool) -> Data {
        Data((ok ? "{\"ok\":true}\n" : "{\"ok\":false}\n").utf8)
    }

    /// Parses one strict NDJSON request line (without trailing newline). Rejects empty, oversized, NUL/non-UTF-8,
    /// malformed JSON, extra keys, or unknown actions.
    public static func parseRequest(_ line: Data) -> UnlockDaemonAction? {
        guard !line.isEmpty, line.count <= UnlockDaemonConstants.maxLineBytes, !line.contains(0) else { return nil }
        guard let text = String(data: line, encoding: .utf8) else { return nil }
        for action in [UnlockDaemonAction.reveal, .pressReturn]
        where matchesJSONTokens(text, ["{", "\"action\"", ":", "\"\(action.rawValue)\"", "}"]) {
            return action
        }
        return nil
    }

    /// Returns true iff the reply line is valid JSON with `{"ok":true}`.
    public static func parseReply(_ line: Data) -> Bool {
        guard !line.isEmpty, line.count <= UnlockDaemonConstants.maxLineBytes, !line.contains(0) else { return false }
        guard let text = String(data: line, encoding: .utf8) else { return false }
        return matchesJSONTokens(text, ["{", "\"ok\"", ":", "true", "}"])
    }

    private static func matchesJSONTokens(_ text: String, _ tokens: [String]) -> Bool {
        var rest = text.utf8[...]
        func skipWhitespace() {
            while let first = rest.first,
                first == UInt8(ascii: " ") || first == UInt8(ascii: "\t")
                    || first == UInt8(ascii: "\r") || first == UInt8(ascii: "\n")
            {
                rest.removeFirst()
            }
        }
        for token in tokens {
            skipWhitespace()
            let bytes = token.utf8
            guard rest.starts(with: bytes) else { return false }
            rest.removeFirst(bytes.count)
        }
        skipWhitespace()
        return rest.isEmpty
    }

    /// Only the active console user's non-root UID may talk to the daemon (never root, never `"loginwindow"`).
    public static func isAuthorizedPeerUID(_ peerUID: uid_t, consoleUID: uid_t, consoleUser: String?) -> Bool {
        guard peerUID != 0,
            let consoleUser, !consoleUser.isEmpty, consoleUser != "loginwindow"
        else { return false }
        return peerUID == consoleUID
    }

    /// Socket directory must be a real directory (not a symlink, checked from `lstat`) owned by root.
    public static func isSafeSocketDirectory(mode: mode_t, uid: uid_t) -> Bool {
        (mode & S_IFMT) == S_IFDIR && uid == 0
    }

    /// True iff the on-disk binary changed inode/device and the replacement passes signature verification.
    public static func isBinaryReplaced(
        startup: BinaryIdentity,
        current: BinaryIdentity?,
        verifySignature: () -> Bool
    ) -> Bool {
        guard let current, current != startup else { return false }
        return verifySignature()
    }
}
