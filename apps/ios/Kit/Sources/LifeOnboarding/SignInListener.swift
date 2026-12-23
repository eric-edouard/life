import Foundation
import Network

/// The sign-in page's last redirect, caught on this phone: loopback only, on the page's own port and path, for one
/// matching GET, then closed. Anything else gets a plain refusal. The address carries a one-time code: nothing here
/// logs it, keeps it or says it in an error.
public actor SignInListener {
    public enum Failure: Error, Equatable {
        /// Something else on this phone holds the port.
        case portTaken
        /// Closed, by `close()` or by iOS, before the page came back.
        case closed
    }

    /// The largest request head read: Google's redirect carries its long `scope`.
    private static let headBytes = 16_384

    private let page: SignInPage
    // The actor runs on the queue Network calls back on.
    private let queue = DispatchSerialQueue(label: "life.sign-in-listener")
    private var listeners: [NWListener] = []
    private var connections: [NWConnection] = []
    private var waiter: CheckedContinuation<String, any Error>?
    private var outcome: Result<String, Failure>?
    private var isTaken = false

    public init(page: SignInPage) { self.page = page }

    nonisolated public var unownedExecutor: UnownedSerialExecutor { queue.asUnownedSerialExecutor() }

    /// Binds the port, on both loopback addresses for `localhost`.
    public func start() async throws(Failure) {
        let hosts: [NWEndpoint.Host] =
            page.host == "localhost" ? [.ipv4(.loopback), .ipv6(.loopback)] : [.ipv4(.loopback)]
        for host in hosts {
            guard let port = NWEndpoint.Port(rawValue: page.port) else { throw .portTaken }
            let parameters = NWParameters.tcp
            parameters.requiredLocalEndpoint = .hostPort(host: host, port: port)
            let listener: NWListener
            do { listener = try NWListener(using: parameters) } catch {
                close()
                throw .portTaken
            }
            guard await isReady(listener) else {
                close()
                throw .portTaken
            }
        }
    }

    /// Where the page ended, once. Cancelling the wait closes the listener.
    public func callback() async throws -> String {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                if let outcome {
                    continuation.resume(with: outcome.mapError { $0 as any Error })
                } else {
                    waiter = continuation
                }
            }
        } onCancel: {
            close()
        }
    }

    /// Stops listening; a wait still open throws `closed`.
    nonisolated public func close() {
        queue.async { self.assumeIsolated { $0.shut() } }
    }

    private func shut() {
        finish(.failure(.closed))
        stopListening()
        connections.forEach { $0.cancel() }
        connections = []
    }

    private func isReady(_ listener: NWListener) async -> Bool {
        let (starts, feed) = AsyncStream.makeStream(of: Bool.self)
        listeners.append(listener)
        listener.stateUpdateHandler = { [weak self] state in
            switch state {
            case .ready: feed.yield(true)
            case .failed, .waiting:
                feed.yield(false)
                // iOS took the socket back while the page was up.
                self?.assumeIsolated { $0.finish(.failure(.closed)) }
            case .cancelled: feed.yield(false)
            default: break
            }
        }
        listener.newConnectionHandler = { [weak self] connection in self?.assumeIsolated { $0.take(connection) } }
        listener.start(queue: queue)
        for await isReady in starts { return isReady }
        return false
    }

    private func take(_ connection: NWConnection) {
        connections.append(connection)
        connection.start(queue: queue)
        read(connection, head: Data())
    }

    private func read(_ connection: NWConnection, head: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: Self.headBytes) {
            [weak self] data, _, isComplete, error in
            let head = head + (data ?? Data())
            let isOver = error != nil || isComplete
            self?.assumeIsolated { $0.take(head, isOver: isOver, from: connection) }
        }
    }

    private func take(_ head: Data, isOver: Bool, from connection: NWConnection) {
        if head.range(of: Data("\r\n\r\n".utf8)) != nil {
            answer(connection, head: head)
        } else if isOver || head.count >= Self.headBytes {
            connection.cancel()
        } else {
            read(connection, head: head)
        }
    }

    private func answer(_ connection: NWConnection, head: Data) {
        // Not text: no request line, so it matches nothing.
        let line = String(bytes: head.prefix { $0 != UInt8(ascii: "\r") }, encoding: .utf8) ?? ""
        let callback = isTaken || outcome != nil ? nil : page.callback(requestLine: line)
        let (status, words) =
            callback != nil ? ("200 OK", "Done. Go back to Life.") : ("404 Not Found", "Nothing here.")
        let response =
            "HTTP/1.1 \(status)\r\nContent-Type: text/plain; charset=utf-8\r\n"
            + "Content-Length: \(words.utf8.count)\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n\(words)"
        if callback != nil {
            isTaken = true
            stopListening()
        }
        connection.send(
            content: Data(response.utf8), isComplete: true,
            completion: .contentProcessed { [weak self] _ in
                connection.cancel()
                if let callback { self?.assumeIsolated { $0.finish(.success(callback)) } }
            })
    }

    private func finish(_ result: Result<String, Failure>) {
        // Once one matching request is in, closing the listeners is not a failure.
        if outcome != nil || isTaken && result == .failure(.closed) { return }
        outcome = result
        waiter?.resume(with: result.mapError { $0 as any Error })
        waiter = nil
    }

    private func stopListening() {
        listeners.forEach { $0.cancel() }
        listeners = []
    }
}
