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

    func readComputerClipboard(
        view: String,
        exchange: @escaping @Sendable (URLRequest, Duration) async throws -> (Data, HTTPURLResponse) = Self.whole
    ) async throws -> ComputerScreen.ClipboardContent {
        try await files(
            method: "GET", path: "computer-screen/clipboard",
            query: [URLQueryItem(name: "view", value: view)], type: nil,
            timeout: Self.readTimeoutSeconds, of: try await session.pairing(),
            words: { (_: ComputerScreen.ClipboardContent) in "" },
            exchange: { request in
                let (data, answer) = try await exchange(request, Self.inputIdle)
                switch answer.statusCode {
                case 200:
                    return (try JSONDecoder().decode(ComputerScreen.ClipboardContent.self, from: data), answer)
                case 403: throw MCPError.failed(Self.linkOnly)
                case 404: throw MCPError.needsUpdate("Update Life on your computer to share the clipboard.")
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
                case 404: throw MCPError.needsUpdate("Update Life on your computer to share the clipboard.")
                case 413: throw MCPError.refused("Clipboard text is too large (64 KB max).")
                case 409: throw MCPError.refused(Self.clipboardError(String(bytes: data, encoding: .utf8) ?? ""))
                default: throw MCPError.failed("Couldn’t send clipboard to your computer.")
                }
            })
    }

    /// Types his card into the card's open checkout browser (`POST /browser-turn/card`, phone over Mac link only).
    func fillBrowserTurnCard(_ write: BrowserTurn.CardWrite, for target: PairingTarget) async throws
        -> Set<BrowserTurn.CardPart.Kind>
    {
        struct Filled: Decodable { let filled: [String] }
        let pairing = try await session.pairing(for: target)
        guard pairing.macLink != nil else { throw MCPError.failed(Self.cardLinkOnly) }
        let body = try JSONEncoder().encode(write)
        return try await files(
            method: "POST", path: "browser-turn/card", type: "application/json",
            timeout: Self.readTimeoutSeconds, of: pairing,
            words: { (_: Set<BrowserTurn.CardPart.Kind>) in "" },
            exchange: { request in
                var request = request
                request.httpBody = body
                let (data, answer) = try await Self.whole(request, idle: Self.inputIdle)
                switch answer.statusCode {
                case 200:
                    let filled = try JSONDecoder().decode(Filled.self, from: data).filled
                    return (Set(filled.compactMap(BrowserTurn.CardPart.Kind.init(rawValue:))), answer)
                case 403: throw MCPError.failed(Self.cardLinkOnly)
                case 404: throw MCPError.needsUpdate("Update Life on your computer to fill your card.")
                case 409:
                    let words = String(bytes: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
                    throw MCPError.refused((words?.isEmpty == false ? words : nil) ?? "Your card wasn’t filled.")
                default: throw MCPError.failed("Your card wasn’t filled.")
                }
            })
    }

    /// Exports the card's current public checkout URL and sanitized guest cookies (`POST /browser-turn/handoff`, phone
    /// over Mac link only).
    func handoffBrowserTurn(ref: String, cardVersion: String, for target: PairingTarget) async throws
        -> BrowserTurn.Handoff
    {
        struct Request: Encodable {
            let ref: String
            let cardVersion: String
        }
        let pairing = try await session.pairing(for: target)
        guard pairing.macLink != nil else { throw MCPError.failed(Self.handoffLinkOnly) }
        let body = try JSONEncoder().encode(Request(ref: ref, cardVersion: cardVersion))
        return try await files(
            method: "POST", path: "browser-turn/handoff", type: "application/json",
            timeout: Self.readTimeoutSeconds, of: pairing,
            words: { (_: BrowserTurn.Handoff) in "" },
            exchange: { request in
                var request = request
                request.httpBody = body
                let (data, answer) = try await Self.whole(request, idle: Self.stillIdle)
                switch answer.statusCode {
                case 200:
                    return (try JSONDecoder().decode(BrowserTurn.Handoff.self, from: data), answer)
                case 403: throw MCPError.failed(Self.handoffLinkOnly)
                case 404: throw MCPError.needsUpdate("Update Life on your computer to open checkout here.")
                case 409:
                    let words = String(bytes: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines)
                    throw MCPError.refused(
                        (words?.isEmpty == false ? words : nil) ?? "Couldn’t hand off checkout from your computer.")
                default: throw MCPError.failed("Couldn’t hand off checkout from your computer.")
                }
            })
    }

    private static func clipboardError(_ code: String) -> String {
        viewError(code, else: "Couldn’t reach your computer’s clipboard.")
    }

    private static func viewError(_ code: String, else other: String) -> String {
        switch code.trimmingCharacters(in: .whitespacesAndNewlines) {
        case "locked": "Your computer is locked."
        case "off": "See my computer is off."
        case "no-view": "Your computer’s screen is no longer open here."
        case "too-large": "Clipboard text is too large (64 KB max)."
        default: other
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
        case 404: throw MCPError.needsUpdate("Update Life on your computer to see it from here.")
        default: return answer
        }
    }

    /// Whatever it answered, its status unread.
    static func answer(
        to request: URLRequest, idle: Duration,
        response: @escaping @Sendable (HTTPURLResponse) -> Void = { _ in /* Read once it is whole. */ },
        body: @escaping @Sendable (Data) -> Void
    ) async throws -> HTTPURLResponse {
        guard let macLink = request.macLink else { throw MCPError.failed(Self.linkOnly) }
        #if DEBUG
            // The end-to-end tests' fake Life answers in place of the link, as for every other request.
            if !MacLinkURLProtocol.protocolsOfTests.isEmpty {
                let (data, answer) = try await MacLinkURLProtocol.makeURLSession().data(for: request)
                guard let answer = answer as? HTTPURLResponse else { throw URLError(.badServerResponse) }
                response(answer)
                body(data)
                return answer
            }
        #endif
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

    private static let cardLinkOnly = "Your computer fills your card only from an iPhone paired by its QR code."
    private static let handoffLinkOnly = "Your computer hands off checkout only to an iPhone paired by its QR code."
    private static let linkOnly = "Your computer shows its screen only to an iPhone paired by its QR code."
}
