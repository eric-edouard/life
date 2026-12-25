import Darwin
import Foundation
import UnlockRules

/// Client used by `life-unlock` to ask the root LaunchDaemon (`Contents/MacOS/Life --unlock-daemon`) for a single
/// lock-screen `reveal` or `return`. One connection per action with a strict 2 s I/O timeout.
struct UnlockDaemonClient: Sendable {
    let socketPath: String

    init(socketPath: String = UnlockDaemonConstants.socketPath) {
        self.socketPath = socketPath
    }

    func send(_ action: UnlockDaemonAction) -> Bool {
        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { Darwin.close(fd) }
        configureSocketTimeouts(fd)

        guard connectUnixSocket(fd, path: socketPath) else { return false }
        let request = UnlockDaemonProtocol.encodeRequest(action)
        guard writeAll(fd, data: request) else { return false }
        guard let line = readLine(fd, maxBytes: UnlockDaemonConstants.maxLineBytes) else { return false }
        return UnlockDaemonProtocol.parseReply(line)
    }
}

private func configureSocketTimeouts(_ fd: Int32) {
    var nosigpipe: Int32 = 1
    _ = setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &nosigpipe, socklen_t(MemoryLayout<Int32>.size))
    var timeout = timeval(tv_sec: UnlockDaemonConstants.ioTimeoutSeconds, tv_usec: 0)
    _ = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    _ = setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
}

private func connectUnixSocket(_ fd: Int32, path: String) -> Bool {
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
    guard path.utf8.count < maxLen else { return false }
    _ = withUnsafeMutablePointer(to: &addr.sun_path.0) { ptr in
        path.withCString { strncpy(ptr, $0, maxLen - 1) }
    }
    return withUnsafePointer(to: &addr) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) == 0
        }
    }
}

private func writeAll(_ fd: Int32, data: Data) -> Bool {
    data.withUnsafeBytes { raw -> Bool in
        guard let base = raw.baseAddress else { return false }
        var offset = 0
        while offset < data.count {
            let sent = Darwin.send(fd, base.advanced(by: offset), data.count - offset, 0)
            if sent > 0 {
                offset += sent
            } else if sent < 0 && errno == EINTR {
                continue
            } else {
                return false
            }
        }
        return true
    }
}

private func readLine(_ fd: Int32, maxBytes: Int) -> Data? {
    var buffer = Data()
    buffer.reserveCapacity(64)
    var byte: UInt8 = 0
    while buffer.count <= maxBytes {
        let got = Darwin.read(fd, &byte, 1)
        if got == 1 {
            if byte == 0x0A { return buffer }
            buffer.append(byte)
        } else if got < 0 && errno == EINTR {
            continue
        } else {
            return nil
        }
    }
    return nil
}
