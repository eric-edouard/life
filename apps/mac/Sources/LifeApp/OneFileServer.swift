import Darwin
import Foundation

/// Hands one file to one reader on this Mac, once: Sparkle takes an update from an address, never from a file. It
/// listens on loopback alone, at an address nobody can guess, and is gone after the file or a minute without a reader.
enum OneFileServer {
    /// Nil when it can't open the file or listen. The file may be deleted as soon as this returns.
    static func start(_ file: URL, waitSeconds: Int = 60) -> URL? {
        let source = open(file.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard source >= 0 else { return nil }
        let listener = socket(AF_INET, SOCK_STREAM, 0)
        guard listener >= 0 else {
            close(source)
            return nil
        }
        _ = fcntl(listener, F_SETFD, FD_CLOEXEC)
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        var length = socklen_t(MemoryLayout<sockaddr_in>.size)
        let isListening = withUnsafeMutablePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(listener, $0, length) == 0 && listen(listener, 4) == 0 && getsockname(listener, $0, &length) == 0
            }
        }
        // `localhost` is the one plain address the app may read (`NSExceptionDomains`). The name stays the release's:
        // Sparkle picks how to unpack a file by it.
        let secret = UUID().uuidString.lowercased()
        let base = URL(string: "http://localhost:\(UInt16(bigEndian: address.sin_port))/\(secret)")
        guard isListening, let url = base?.appending(path: file.lastPathComponent) else {
            close(listener)
            close(source)
            return nil
        }
        let path = url.path(percentEncoded: true)
        Thread.detachNewThread {
            serve(source, on: listener, at: path, until: Date(timeIntervalSinceNow: Double(waitSeconds)))
            close(listener)
            close(source)
        }
        return url
    }

    private static func serve(_ source: Int32, on listener: Int32, at path: String, until end: Date) {
        while case let left = end.timeIntervalSinceNow, left > 0 {
            var waiting = pollfd(fd: listener, events: Int16(POLLIN), revents: 0)
            guard poll(&waiting, 1, Int32(left * 1000) + 1) > 0 else { continue }
            let reader = accept(listener, nil, nil)
            guard reader >= 0 else { continue }
            defer { close(reader) }
            var on: Int32 = 1
            var patience = timeval(tv_sec: 30, tv_usec: 0)
            setsockopt(reader, SOL_SOCKET, SO_NOSIGPIPE, &on, socklen_t(MemoryLayout<Int32>.size))
            setsockopt(reader, SOL_SOCKET, SO_SNDTIMEO, &patience, socklen_t(MemoryLayout<timeval>.size))
            // A caller that connects and says nothing must not use up Sparkle's minute.
            patience.tv_sec = 5
            setsockopt(reader, SOL_SOCKET, SO_RCVTIMEO, &patience, socklen_t(MemoryLayout<timeval>.size))
            guard requestLine(of: reader) == "GET \(path) HTTP/1.1" else {
                write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", to: reader)
                continue
            }
            if send(source, to: reader) { return }
        }
    }

    private static func requestLine(of reader: Int32) -> String? {
        var request = Data()
        var bytes = [UInt8](repeating: 0, count: 4096)
        while request.count < 32_768 {
            let count = recv(reader, &bytes, bytes.count, 0)
            guard count > 0 else { return nil }
            request.append(contentsOf: bytes[..<count])
            guard request.range(of: Data("\r\n\r\n".utf8)) != nil else { continue }
            guard let end = request.range(of: Data("\r\n".utf8)) else { return nil }
            return String(data: request[..<end.lowerBound], encoding: .utf8)
        }
        return nil
    }

    @discardableResult
    private static func write(_ text: String, to reader: Int32) -> Bool {
        let bytes = Array(text.utf8)
        return Darwin.send(reader, bytes, bytes.count, 0) == bytes.count
    }

    /// True once every byte went. The system copies from the file to the socket itself: nothing is held in memory.
    private static func send(_ source: Int32, to reader: Int32) -> Bool {
        var found = stat()
        guard fstat(source, &found) == 0,
            write(
                "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: \(found.st_size)\r\n"
                    + "Connection: close\r\n\r\n", to: reader)
        else { return false }
        var sent: off_t = 0
        while sent < found.st_size {
            var count = found.st_size - sent
            let result = sendfile(source, reader, sent, &count, nil, 0)
            sent += count
            // Nothing more to read: the file got shorter.
            if count == 0, result == 0 || errno != EINTR { return false }
        }
        return true
    }
}
