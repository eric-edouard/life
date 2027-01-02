import LifeWire
import Foundation
import MacLink

/// One HTTP exchange, its failures as `MCPError`. `URLSession` is the only thing a test replaces (a `URLProtocol`).
struct LifeHTTP: Sendable {
    /// Internal marker for a dropped connection (`URLError.networkConnectionLost`) on a call eligible for one retry, or
    /// on a tap of his.
    struct ConnectionLost: Error {}

    let session: URLSession

    func data(
        for request: URLRequest, followingRedirects: Bool = true, reportConnectionLost: Bool = false
    ) async throws -> (Data, HTTPURLResponse) {
        do {
            let (data, response) = try await session.data(
                for: request, delegate: followingRedirects ? nil : NoRedirect())
            guard let http = response as? HTTPURLResponse else { throw MCPError.failed("Not an HTTP answer.") }
            return (data, http)
        } catch let error as URLError where reportConnectionLost && error.code == .networkConnectionLost {
            if Task.isCancelled { throw MCPError.cancelled }
            throw ConnectionLost()
        } catch { throw MCPError.of(error) }
    }

    /// One idempotent GET whose stale connection may drop once before any answer arrives.
    func dataRetryingDropOnce(
        for request: URLRequest, followingRedirects: Bool = true
    ) async throws -> (Data, HTTPURLResponse) {
        do {
            return try await data(for: request, followingRedirects: followingRedirects, reportConnectionLost: true)
        } catch is ConnectionLost {
            return try await data(for: request, followingRedirects: followingRedirects, reportConnectionLost: false)
        }
    }

    /// Sends `file` as the body, read from disk as it goes; `sent` hears the bytes gone so far.
    func upload(
        _ file: URL, as request: URLRequest, sent: @escaping @Sendable (Int64) -> Void
    ) async throws -> (Data, HTTPURLResponse) {
        do {
            if let macLink = request.macLink {
                return try await MacLinkDialer.shared.upload(file, as: request, with: macLink, sent: sent)
            }
            let (data, response) = try await session.upload(for: request, fromFile: file, delegate: SentBytes(sent))
            guard let http = response as? HTTPURLResponse else { throw MCPError.failed("Not an HTTP answer.") }
            return (data, http)
        } catch { throw MCPError.of(error) }
    }

    /// The answer's body as a file of its caller's, to move or delete.
    func download(
        for request: URLRequest, reportConnectionLost: Bool = false
    ) async throws -> (URL, HTTPURLResponse) {
        do {
            let (file, response) = try await session.download(for: request)
            guard let http = response as? HTTPURLResponse else { throw MCPError.failed("Not an HTTP answer.") }
            return (file, http)
        } catch let error as URLError where reportConnectionLost && error.code == .networkConnectionLost {
            if Task.isCancelled { throw MCPError.cancelled }
            throw ConnectionLost()
        } catch { throw MCPError.of(error) }
    }

    func get(_ url: URL, over macLink: MacLinkAddress?) async throws -> (Data, HTTPURLResponse) {
        var request = URLRequest(url: url)
        request.macLink = macLink
        request.timeoutInterval = MCPClient.readTimeoutSeconds
        request.setValue("application/json", forHTTPHeaderField: "accept")
        return try await data(for: request)
    }

    static func post(_ url: URL, form: [(String, String)], over macLink: MacLinkAddress?) -> URLRequest {
        var request = URLRequest(url: url)
        request.macLink = macLink
        request.timeoutInterval = MCPClient.readTimeoutSeconds
        request.httpMethod = "POST"
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "content-type")
        request.httpBody = Data(form.map { "\(escape($0.0))=\(escape($0.1))" }.joined(separator: "&").utf8)
        return request
    }

    private static let unreserved = CharacterSet(
        charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
    private static func escape(_ text: String) -> String {
        text.addingPercentEncoding(withAllowedCharacters: unreserved) ?? text
    }
}

/// `URLSession`'s own count of an upload's bytes.
private final class SentBytes: NSObject, URLSessionTaskDelegate, Sendable {
    private let sent: @Sendable (Int64) -> Void

    init(_ sent: @escaping @Sendable (Int64) -> Void) { self.sent = sent }

    func urlSession(
        _ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64,
        totalBytesExpectedToSend: Int64
    ) { sent(totalBytesSent) }
}

/// The approval answers with a redirect to an address that is never opened: its `code` is read, not followed.
final class NoRedirect: NSObject, URLSessionTaskDelegate, Sendable {
    func urlSession(
        _ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest
    ) async -> URLRequest? { nil }
}
