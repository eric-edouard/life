import Foundation
import LifeWire
import MacLink
import Synchronization

extension MCPClient {
    /// A page at rest sends nothing. A look goes out every few seconds beside it and notices a dead connection first.
    private static let pageIdleSeconds: TimeInterval = 300

    /// A handed-over page as it moves (`GET /browser-turn/stream`), until the stream is over or the caller's task is.
    func streamBrowserTurn(
        ref: String, cardVersion: String, viewport: BrowserTurn.Viewport?, for target: PairingTarget,
        hear: @escaping @Sendable (BrowserTurnStream.Heard) -> Void
    ) async throws {
        var query = [URLQueryItem(name: "ref", value: ref), URLQueryItem(name: "cardVersion", value: cardVersion)]
        if let viewport {
            query += [
                URLQueryItem(name: "width", value: "\(viewport.width)"),
                URLQueryItem(name: "height", value: "\(viewport.height)"),
            ]
        }
        _ = try await files(
            method: "GET", path: "browser-turn/stream", query: query, type: nil, timeout: Self.pageIdleSeconds,
            of: try await session.pairing(for: target), words: { (_: Void) in "" },
            exchange: { request in
                guard request.macLink != nil else { return ((), try await pageOverWeb(request, hear)) }
                return ((), try await Self.pageOverMacLink(request, hear))
            })
    }

    /// Straight on the Mac link: leaving ends this exchange alone, and his next tap keeps the connection.
    private static func pageOverMacLink(
        _ request: URLRequest, _ hear: @escaping @Sendable (BrowserTurnStream.Heard) -> Void
    ) async throws -> HTTPURLResponse {
        struct Reading {
            var isPage = false
            var parser = BrowserTurnStream.Parser()
            var failure: (any Error)?
        }
        let reading = Mutex(Reading())
        let answer = try await answer(to: request, idle: .seconds(pageIdleSeconds)) { head in
            reading.withLock { $0.isPage = head.statusCode == 200 }
        } body: { data in
            let heard = reading.withLock { reading -> [BrowserTurnStream.Heard] in
                guard reading.isPage, reading.failure == nil else { return [] }
                do { return try reading.parser.take(data) } catch {
                    reading.failure = error
                    return []
                }
            }
            for one in heard { hear(one) }
        }
        if let failure = reading.withLock({ $0.failure }) { throw failure }
        return answer
    }

    private func pageOverWeb(
        _ request: URLRequest, _ hear: @escaping @Sendable (BrowserTurnStream.Heard) -> Void
    ) async throws -> HTTPURLResponse {
        do {
            let (bytes, response) = try await http.session.bytes(for: request, delegate: NoRedirect())
            guard let answer = response as? HTTPURLResponse else { throw MCPError.streamDropped }
            guard answer.statusCode == 200 else { return answer }
            var parser = BrowserTurnStream.Parser()
            var chunk = Data()
            for try await byte in bytes {
                chunk.append(byte)
                guard chunk.count >= parser.missing else { continue }
                for one in try parser.take(chunk) { hear(one) }
                chunk = Data()
            }
            return answer
        } catch { throw MCPError.of(error) }
    }
}
