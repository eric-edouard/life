import Darwin
import Foundation
import Testing
import UnlockRules

@Suite("UnlockDaemonProtocol")
struct UnlockDaemonProtocolTests {
    @Test("encode and parse valid actions")
    func validActions() {
        for action in [UnlockDaemonAction.reveal, .pressReturn] {
            let encoded = UnlockDaemonProtocol.encodeRequest(action)
            #expect(encoded.last == 0x0A)
            let line = encoded.dropLast()
            #expect(UnlockDaemonProtocol.parseRequest(Data(line)) == action)
        }
        #expect(UnlockDaemonProtocol.parseRequest(Data(" { \"action\" : \"reveal\" } ".utf8)) == .reveal)
        #expect(UnlockDaemonProtocol.parseRequest(Data("{\"action\": \"return\"}".utf8)) == .pressReturn)
    }

    @Test("rejects invalid, extra-key, oversized, NUL, and non-UTF8 requests")
    func rejectsMalformedRequests() {
        let bad: [Data] = [
            Data(),
            Data("{}".utf8),
            Data("{\"action\":\"type\"}".utf8),
            Data("{\"action\":\"reveal\",\"text\":\"secret\"}".utf8),
            Data("{\"action\":\"return\",\"extra\":1}".utf8),
            Data("not json".utf8),
            Data("[\"reveal\"]".utf8),
            Data("{\"action\":\"reveal\"}\u{0000}".utf8),
            Data([0xFF, 0xFE, 0xFD]),
            Data(repeating: UInt8(ascii: "a"), count: UnlockDaemonConstants.maxLineBytes + 1),
        ]
        for line in bad {
            #expect(UnlockDaemonProtocol.parseRequest(line) == nil)
        }
    }

    @Test("encode and parse replies")
    func replies() {
        let okLine = Data(UnlockDaemonProtocol.encodeReply(ok: true).dropLast())
        let failLine = Data(UnlockDaemonProtocol.encodeReply(ok: false).dropLast())
        #expect(UnlockDaemonProtocol.parseReply(okLine))
        #expect(UnlockDaemonProtocol.parseReply(Data(" { \"ok\" : true } ".utf8)))
        #expect(!UnlockDaemonProtocol.parseReply(failLine))
        #expect(!UnlockDaemonProtocol.parseReply(Data()))
        #expect(!UnlockDaemonProtocol.parseReply(Data("{\"ok\":\"yes\"}".utf8)))
        #expect(!UnlockDaemonProtocol.parseReply(Data("{\"ok\":true,\"extra\":1}".utf8)))
        #expect(!UnlockDaemonProtocol.parseReply(Data("garbage".utf8)))
    }

    @Test("peer UID auth allows only active non-root console user")
    func peerAuth() {
        #expect(UnlockDaemonProtocol.isAuthorizedPeerUID(501, consoleUID: 501, consoleUser: "alex"))
        #expect(!UnlockDaemonProtocol.isAuthorizedPeerUID(0, consoleUID: 0, consoleUser: "root"))
        #expect(!UnlockDaemonProtocol.isAuthorizedPeerUID(0, consoleUID: 501, consoleUser: "alex"))
        #expect(!UnlockDaemonProtocol.isAuthorizedPeerUID(502, consoleUID: 501, consoleUser: "alex"))
        #expect(!UnlockDaemonProtocol.isAuthorizedPeerUID(501, consoleUID: 501, consoleUser: "loginwindow"))
        #expect(!UnlockDaemonProtocol.isAuthorizedPeerUID(501, consoleUID: 501, consoleUser: ""))
        #expect(!UnlockDaemonProtocol.isAuthorizedPeerUID(501, consoleUID: 501, consoleUser: nil))
    }

    @Test("socket directory must be root-owned real directory, never symlink")
    func socketDirectoryGuard() {
        #expect(UnlockDaemonProtocol.isSafeSocketDirectory(mode: S_IFDIR | 0o755, uid: 0))
        #expect(!UnlockDaemonProtocol.isSafeSocketDirectory(mode: S_IFLNK | 0o755, uid: 0))
        #expect(!UnlockDaemonProtocol.isSafeSocketDirectory(mode: S_IFREG | 0o644, uid: 0))
        #expect(!UnlockDaemonProtocol.isSafeSocketDirectory(mode: S_IFDIR | 0o755, uid: 501))
    }

    @Test("binary replacement requires changed identity and valid signature")
    func binaryReplacement() {
        let startup = UnlockDaemonProtocol.BinaryIdentity(device: 1, inode: 100)
        let same = UnlockDaemonProtocol.BinaryIdentity(device: 1, inode: 100)
        let replaced = UnlockDaemonProtocol.BinaryIdentity(device: 1, inode: 200)

        #expect(!UnlockDaemonProtocol.isBinaryReplaced(startup: startup, current: same) { true })
        #expect(!UnlockDaemonProtocol.isBinaryReplaced(startup: startup, current: nil) { true })
        #expect(!UnlockDaemonProtocol.isBinaryReplaced(startup: startup, current: replaced) { false })
        #expect(UnlockDaemonProtocol.isBinaryReplaced(startup: startup, current: replaced) { true })
    }
}
