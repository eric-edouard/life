import Foundation
import LifeWire
import MacLink
import Synchronization

/// His computer's screen and his hands on it: straight on the Mac link, the only way Life gives them. `URLSession` would
/// let the whole link go when he closes the viewer, and hears nothing while his computer wakes.
extension MCPClient {
    /// The computer draws at least once a second; its first picture may wait for its display to wake.
    private static let screenIdle = Duration.seconds(20)
    /// Under the 10 s of silence after which the computer ends the view itself.
    private static let inputIdle = Duration.seconds(8)
    /// Past the 8 s the computer gives a still.
    private static let stillIdle = Duration.seconds(12)

    func viewComputerScreen(_ hear: @escaping @Sendable (ComputerScreen.Heard) -> Void) async throws {
        struct Reading {
            var status = 0
            var parser = ComputerScreen.Parser()
            var failure: (any Error)?
        }
        _ = try await files(
            method: "GET", path: "computer-screen", type: nil, timeout: Self.readTimeoutSeconds,
            of: try await session.pairing(),
            words: { (_: Void) in "" },
            exchange: { request in
                let reading = Mutex(Reading())
                let answer = try await Self.exchange(request, idle: Self.screenIdle) { head in
                    reading.withLock { $0.status = head.statusCode }
                    if head.statusCode == 200, let view = head.value(forHTTPHeaderField: "x-life-view") {
                        hear(.opened(view))
                    }
                } body: { data in
                    let heard = reading.withLock { reading -> [ComputerScreen.Heard] in
                        guard reading.status == 200, reading.failure == nil else { return [] }
                        do { return try reading.parser.take(data) } catch {
                            reading.failure = error
                            return []
                        }
                    }
                    for one in heard { hear(one) }
                }
                if let failure = reading.withLock({ $0.failure }) { throw failure }
                return ((), answer)
            })
    }

    func readComputerStill() async throws -> ComputerScreen.Still {
        do {
            return .picture(
                try await files(
                    method: "GET", path: "computer-screen/still", type: nil, timeout: Self.readTimeoutSeconds,
                    of: try await session.pairing(), words: { (_: Data) in "" },
                    exchange: { request in
                        let taken = Mutex(Data())
                        let answer = try await Self.answer(to: request, idle: Self.stillIdle) { data in
                            taken.withLock { $0.append(data) }
                        }
                        let data = taken.withLock { $0 }
                        switch answer.statusCode {
                        case 409: throw MCPError.refused(String(bytes: data, encoding: .utf8) ?? "")
                        // Never its screen to this phone, or an older Life: asking again changes nothing.
                        case 403, 404: throw MCPError.refused(ComputerScreen.Ending.unsupported.rawValue)
                        default: return (data, answer)
                        }
                    }))
        } catch MCPError.refused(let why) {
            return .nothing(ComputerScreen.Ending(rawValue: why) ?? .failed)
        }
    }

    func sendComputerScreenInput(_ batch: ComputerScreen.Batch) async throws {
        let body = try JSONEncoder().encode(batch)
        _ = try await files(
            method: "POST", path: "computer-screen/input", type: "application/json", timeout: Self.readTimeoutSeconds,
            of: try await session.pairing(), words: { (_: Void) in "" },
            exchange: { request in
                var request = request
                request.httpBody = body
                let answer = try await Self.exchange(request, idle: Self.inputIdle)
                // The view is over there, or never was.
                if answer.statusCode == 409 { throw MCPError.refused("Your computer’s screen is no longer open here.") }
                return ((), answer)
            })
    }

    static func clipboardReadTarget(view: String) -> (path: String, query: [URLQueryItem]) {
        ("computer-screen/clipboard", [URLQueryItem(name: "view", value: view)])
    }

    func readComputerClipboard(view: String) async throws -> ComputerScreen.ClipboardContent {
        let target = Self.clipboardReadTarget(view: view)
        return try await files(
            method: "GET", path: target.path, query: target.query, type: nil,
            timeout: Self.readTimeoutSeconds, of: try await session.pairing(),
            words: { (_: ComputerScreen.ClipboardContent) in "" },
            exchange: { request in
                let (data, answer) = try await Self.whole(request, idle: Self.inputIdle)
                switch answer.statusCode {
                case 200:
                    return (try JSONDecoder().decode(ComputerScreen.ClipboardContent.self, from: data), answer)
                case 403: throw MCPError.failed(Self.linkOnly)
                case 404: throw MCPError.failed("Update Life on your computer to share the clipboard.")
                case 409: throw MCPError.refused(Self.clipboardError(String(bytes: data, encoding: .utf8) ?? ""))
                default: throw MCPError.failed("Couldn’t read your computer’s clipboard.")
                }
            })
    }

    func writeComputerClipboard(_ write: ComputerScreen.ClipboardWrite) async throws {
        let body = try JSONEncoder().encode(write)
        _ = try await files(
            method: "POST", path: "computer-screen/clipboard", type: "application/json",
            timeout: Self.readTimeoutSeconds, of: try await session.pairing(), words: { (_: Void) in "" },
            exchange: { request in
                var request = request
                request.httpBody = body
                let (data, answer) = try await Self.whole(request, idle: Self.inputIdle)
                switch answer.statusCode {
                case 200: return ((), answer)
                case 400: throw MCPError.refused("iPhone clipboard is empty.")
                case 403: throw MCPError.failed(Self.linkOnly)
                case 404: throw MCPError.failed("Update Life on your computer to share the clipboard.")
                case 413: throw MCPError.refused("Clipboard text is too large (64 KB max).")
                case 409: throw MCPError.refused(Self.clipboardError(String(bytes: data, encoding: .utf8) ?? ""))
                default: throw MCPError.failed("Couldn’t send clipboard to your computer.")
                }
            })
    }

    private static func clipboardError(_ code: String) -> String {
        switch code.trimmingCharacters(in: .whitespacesAndNewlines) {
        case "locked": "Your computer is locked."
        case "off": "See my computer is off."
        case "no-view": "Your computer’s screen is no longer open here."
        case "too-large": "Clipboard text is too large (64 KB max)."
        default: "Couldn’t reach your computer’s clipboard."
        }
    }

    /// One whole answer over the Mac link, its status unread.
    static func whole(_ request: URLRequest, idle: Duration) async throws -> (Data, HTTPURLResponse) {
        let taken = Mutex(Data())
        let answer = try await Self.answer(to: request, idle: idle) { data in taken.withLock { $0.append(data) } }
        return (taken.withLock { $0 }, answer)
    }

    private static func exchange(
        _ request: URLRequest, idle: Duration,
        response: @escaping @Sendable (HTTPURLResponse) -> Void = { _ in /* Its status is enough. */ },
        body: @escaping @Sendable (Data) -> Void = { _ in /* Its status is enough. */ }
    ) async throws -> HTTPURLResponse {
        let answer = try await answer(to: request, idle: idle, response: response, body: body)
        switch answer.statusCode {
        case 403: throw MCPError.failed(Self.linkOnly)
        case 404: throw MCPError.failed("Update Life on your computer to see it from here.")
        default: return answer
        }
    }

    /// Whatever it answered, its status unread.
    private static func answer(
        to request: URLRequest, idle: Duration,
        response: @escaping @Sendable (HTTPURLResponse) -> Void = { _ in /* Read once it is whole. */ },
        body: @escaping @Sendable (Data) -> Void
    ) async throws -> HTTPURLResponse {
        guard let macLink = request.macLink else { throw MCPError.failed(Self.linkOnly) }
        let head = Mutex<HTTPURLResponse?>(nil)
        do {
            try await MacLinkDialer.shared.exchange(request, with: macLink, idle: idle) { answer in
                head.withLock { $0 = answer }
                response(answer)
            } body: {
                body($0)
            }
        } catch { throw MCPError.of(error) }
        guard let answer = head.withLock({ $0 }) else { throw MCPError.streamDropped }
        return answer
    }

    private static let linkOnly = "Your computer shows its screen only to an iPhone paired by its QR code."
}
