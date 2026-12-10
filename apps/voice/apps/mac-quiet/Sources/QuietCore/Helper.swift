import CoreAudio
import Foundation
import Network

// The Foundation socket operations the helper uses, also driven synchronously by the transport tests.
protocol HelperSocket: AnyObject, Sendable {
    var response: URLResponse? { get }
    var closeReason: Data? { get }
    func resume()
    func cancel()
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?)
    func send(_ message: URLSessionWebSocketTask.Message, completionHandler: @escaping @Sendable ((any Error)?) -> Void)
    func receive(completionHandler: @escaping @Sendable (Result<URLSessionWebSocketTask.Message, any Error>) -> Void)
    func sendPing(pongReceiveHandler: @escaping @Sendable ((any Error)?) -> Void)
}
extension URLSessionWebSocketTask: HelperSocket {}

/// Everything runs on `queue`: Core Audio's listeners, timers, sleep, the socket and network answers all land there,
/// so its state needs no lock.
public final class Helper: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "voice-quiet")
    /// Every process using audio, with its name and listener (needed to remove it).
    var watched: [AudioObjectID: (name: String, listener: AudioObjectPropertyListenerBlock)] = [:]
    /// Every input device, with its running-somewhere listener (needed to remove it).
    var inputDevices: [AudioObjectID: AudioObjectPropertyListenerBlock] = [:]
    /// Events the server hasn't acked yet, oldest first, mirrored in `outboxFile`.
    var outbox = Outbox()
    /// Highest event seq confirmed by the server's `welcome` or `ack` on this connection.
    var ackedSeq = 0
    /// The processes capturing as last reported; nil until the first report, which always goes.
    var reported: [String]?
    var fence = SocketFence()
    /// The socket to the server; `nil` while asleep or waiting to reconnect. It counts once it is open.
    var socket: (any HelperSocket)?
    private var awaitingPong = false
    private var heartbeats = 0
    private var backoff = Backoff()
    private var reconnecting = false
    private var pinger: DispatchSourceTimer?
    private var checker: DispatchSourceTimer?
    private var checks = 0
    private let network = NWPathMonitor()
    /// Calls running now, by id: the hello lists them.
    private var running: Set<String> = []
    /// Outputs finished while no socket was open, sent once one is.
    var unsent: [LLMOutput] = []
    /// Calls killed for running too long.
    var timedOut: Set<String> = []
    private lazy var session: URLSession = {
        let delegateQueue = OperationQueue()
        delegateQueue.underlyingQueue = queue
        return URLSession(configuration: .default, delegate: self, delegateQueue: delegateQueue)
    }()
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()

    private let server: String
    private let outboxFile: URL
    let secrets: Secrets
    let log: @Sendable (String) -> Void
    var makeSocket: ((URLRequest) -> any HelperSocket)?

    public init(server: String, outboxFile: URL, secrets: Secrets, log: @escaping @Sendable (String) -> Void) {
        self.server = server
        self.outboxFile = outboxFile
        self.secrets = secrets
        self.log = log
        let style = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(style.format(date))
        }
        decoder.dateDecodingStrategy = .custom { decoder in
            try style.parse(try decoder.singleValueContainer().decode(String.self))
        }
        super.init()
    }

    public func start() {
        queue.async { [self] in
            do {
                outbox = try Outbox.read(Data(contentsOf: outboxFile), using: decoder)
                save()
            } catch CocoaError.fileReadNoSuchFile {
            } catch {
                // Its events are lost to the server; the file stays for the owner, never overwritten.
                log("outbox unreadable, kept as outbox.json.unreadable: \(error)")
                try? FileManager.default.moveItem(at: outboxFile, to: outboxFile.appendingPathExtension("unreadable"))
            }
            var address = Audio.property(kAudioHardwarePropertyProcessObjectList)
            AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &address, queue) {
                [self] _, _ in rewatch()
            }
            var devicesAddress = Audio.property(kAudioHardwarePropertyDevices)
            AudioObjectAddPropertyListenerBlock(AudioObjectID(kAudioObjectSystemObject), &devicesAddress, queue) {
                [self] _, _ in
                rewatchDevices()
                refresh()
            }
            rewatch()
            // Each process's input flag has a listener (rewatch) and each input device's running-somewhere flag has
            // one (rewatchDevices). Core Audio doesn't always call the per-process listener for DirectCoreAudio
            // clients (FluidVoice), so a 500 ms read of the flags backs it up when another app already holds the mic:
            // start and stop lag stay well inside the server's padding.
            let check = DispatchSource.makeTimerSource(queue: queue)
            check.schedule(
                deadline: .now() + .milliseconds(500), repeating: .milliseconds(500), leeway: .milliseconds(50))
            check.setEventHandler { [self] in
                checks += 1
                // Every 5 s, look for processes or input devices added without a system listener firing.
                if checks % 10 == 0 { rewatch() } else { refresh() }
            }
            check.resume()
            checker = check
            // Ordered heartbeats every 10 s keep the server's privacy watermark fresh; a protocol ping every 30 s
            // catches a dead socket without dropping on brief server stalls.
            let timer = DispatchSource.makeTimerSource(queue: queue)
            timer.schedule(deadline: .now() + 10, repeating: 10, leeway: .seconds(1))
            timer.setEventHandler { [self] in
                tickHeartbeat()
            }
            timer.resume()
            pinger = timer
            // The network back (Wi-Fi rejoined, a dark wake): reconnect now, not after the backoff.
            network.pathUpdateHandler = { [self] path in
                guard path.status == .satisfied, socket == nil, !fence.isAsleep else { return }
                backoff.reset()
                connect()
            }
            network.start(queue: queue)
            connect()
        }
    }

    /// The server hears "sleep", then the socket closes cleanly so the server freezes its watermark now.
    public func sleep() {
        queue.async { [self] in
            let sleepGeneration = fence.beginSleep()
            let sleepSocket = socket
            enqueue(capturing: nil) { [self] in
                guard let sleepGeneration, fence.finishSleep(sleepGeneration), sleepSocket === socket else { return }
                sleepSocket?.cancel(with: .goingAway, reason: nil)
                socket = nil
            }
        }
    }

    /// A fresh socket: one left from before sleep may be dead without knowing it. Its hello says the Mac is awake.
    public func wake() {
        queue.async { [self] in
            fence.wake()
            socket?.cancel()
            socket = nil
            backoff.reset()
            refresh()
            connect()
        }
    }

    /// A new event, now: the processes capturing, or nil for sleep. Kept until the server acks it; the outbox goes
    /// out, then `done`, once sent or when no socket is open.
    func enqueue(capturing: [String]?, then done: (@Sendable () -> Void)? = nil) {
        outbox.add(capturing: capturing, at: .now)
        save()
        sendEvents(then: done)
    }

    private func save() {
        do {
            try FileManager.default.createDirectory(
                at: outboxFile.deletingLastPathComponent(), withIntermediateDirectories: true)
            try encoder.encode(outbox).write(to: outboxFile, options: .atomic)
        } catch {
            log("outbox not saved: \(error)")
        }
    }

    // MARK: Events

    /// Sends every unacked event on the open socket, oldest first; the server applies each seq once and acks it each
    /// time. Nothing here retries on a timer: a new socket and every 10 s heartbeat send them again.
    private func sendEvents(then done: (@Sendable () -> Void)? = nil) {
        let frames = outbox.frames(using: encoder)
        guard let task = socket, fence.isOpen, !frames.isEmpty else {
            done?()
            return
        }
        let generation = fence.generation
        for (index, frame) in frames.enumerated() {
            task.send(.string(frame)) { [self] error in
                queue.async { [self] in
                    if let error { drop(task, generation: generation, error.localizedDescription) }
                    if index == frames.count - 1 { done?() }
                }
            }
        }
    }

    // MARK: The socket

    /// Opens the socket at this helper's protocol, authenticated with the Mac's token.
    func connect() {
        guard socket == nil, let generation = fence.beginConnect() else { return }
        let address = server.replacingOccurrences(of: "http", with: "ws", options: .anchored)
        guard let token = secrets.macToken,
            let url = URL(string: address)?.appending(path: "quiet-ranges/socket")
                .appending(queryItems: [URLQueryItem(name: "protocol", value: String(macProtocol))])
        else {
            fence.drop(generation)
            log("no Mac token in \(Secrets.file.path) for the socket; retrying")
            return reconnect()
        }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let task = makeSocket?(request) ?? session.webSocketTask(with: request)
        socket = task
        task.resume()
        listen(task, generation: generation)
    }

    /// The server speaks to ack an event or to ask for a model call; reading is also how a closed socket shows up.
    private func listen(_ task: any HelperSocket, generation: Int) {
        task.receive { [self] result in
            queue.async { [self] in
                switch result {
                case let .success(.string(message)):
                    if let seq = outbox.ackSeq(message: message) {
                        ackedSeq = max(ackedSeq, seq)
                        save()
                    } else if let applied = Outbox.welcome(message: message) {
                        welcomed(task, generation: generation, applied: applied)
                    } else if let request = LLMRequest(message: message) {
                        run(request)
                    }
                    listen(task, generation: generation)
                case .success: listen(task, generation: generation)
                case .failure: drop(task, generation: generation, "closed")
                }
            }
        }
    }

    public func urlSession(
        _ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?
    ) {
        queue.async { [self] in
            guard webSocketTask === socket else { return }
            awaitingPong = false
            heartbeats = 0
            backoff.reset()
            log("socket open; waiting for the welcome")
        }
    }

    /// The server said the last seq it applied: a file no welcome numbered yet goes above it (`Outbox.rebase`), then
    /// the outbox goes out, then the hello, which vouches for everything sent before it.
    /// Until then nothing is sent.
    func welcomed(_ task: any HelperSocket, generation: Int, applied: Int) {
        guard task === socket, fence.markOpen(generation) else { return }
        ackedSeq = applied
        outbox.rebase(above: applied)
        save()
        let seq = outbox.proofSeq(acked: ackedSeq)
        let at = Date.now
        sendEvents { [self] in
            guard task === socket, fence.isCurrent(generation), fence.isOpen else { return }
            task.send(.string(helloMessage(running: Array(running), at: at, lastSeq: seq))) { [self] error in
                guard let error else { return }
                queue.async { [self] in drop(task, generation: generation, error.localizedDescription) }
            }
            unsent.forEach(answer)
            unsent = []
        }
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        guard let socketTask = task as? URLSessionWebSocketTask else { return }
        queue.async { [self] in drop(socketTask, generation: fence.generation, error?.localizedDescription ?? "closed")
        }
    }

    func tickHeartbeat() {
        guard let task = socket, fence.isOpen else { return }
        let generation = fence.generation
        heartbeats += 1
        let shouldPing = heartbeats % 3 == 0
        if shouldPing, awaitingPong { return drop(task, generation: generation, "no pong in 30 s") }
        refresh()
        let seq = outbox.proofSeq(acked: ackedSeq)
        let at = Date.now
        // Drain unacked events first, then send an ordered heartbeat proving progress through (at, seq).
        sendEvents { [self] in
            guard task === socket, fence.isCurrent(generation), fence.isOpen else { return }
            task.send(.string(heartbeatMessage(at: at, lastSeq: seq))) { [self] error in
                guard let error else { return }
                queue.async { [self] in drop(task, generation: generation, error.localizedDescription) }
            }
        }
        guard shouldPing else { return }
        awaitingPong = true
        task.sendPing { [self] error in
            queue.async { [self] in
                guard task === socket, fence.isCurrent(generation) else { return }
                if let error {
                    drop(task, generation: generation, error.localizedDescription)
                } else {
                    awaitingPong = false
                }
            }
        }
    }

    /// Forgets a socket that closed or went quiet and opens another after the backoff. Asleep, it waits for the wake.
    private func drop(_ task: any HelperSocket, generation: Int, _ why: String) {
        guard task === socket, fence.drop(generation) else { return }
        refused(task)
        task.cancel()
        socket = nil
        let status = (task.response as? HTTPURLResponse)?.statusCode
        let hint =
            switch status {
            case 401: " (is MAC_TOKEN_HASH set?)"
            case 426: " (the server speaks another protocol: install the helper built with it)"
            default: ""
            }
        log("socket \(why)\(hint); reconnecting")
        reconnect()
    }

    /// The current socket closed over an event (`Outbox.refused`): an invalid one is logged and dropped, the capture set
    /// following at once; a seq behind marks the file for renumbering. Only the current socket, and on `queue`, so
    /// the acks it received before the close are already applied. The reason, not the code: Foundation's CloseCode
    /// has no case for a custom one.
    private func refused(_ task: any HelperSocket) {
        guard let reason = task.closeReason else { return }
        let why = String(decoding: reason, as: UTF8.self)
        let now = capturing()
        let dropped = outbox.refused(reason: why, capturing: now, at: .now)
        save()
        if let dropped {
            reported = now
            log("the server refused event \(dropped.seq) as invalid; dropped: \(dropped.frame(using: encoder) ?? "?")")
        } else if why == "seq behind" {
            log("the server applied more than the outbox knows; the next welcome renumbers it")
        }
    }

    private func reconnect() {
        guard !reconnecting, !fence.isAsleep else { return }
        reconnecting = true
        queue.asyncAfter(deadline: .now() + backoff.next()) { [self] in
            reconnecting = false
            connect()
        }
    }

    // MARK: Model calls

    /// Runs one call and answers it on whichever socket is open then (the server keeps a call across a reconnect and
    /// takes even a late answer). The server sends no more calls than it wants run at once.
    private func run(_ request: LLMRequest) {
        let started = Date.now
        running.insert(request.id)
        model(request) { [self] output in
            running.remove(request.id)
            let ms = Int(Date.now.timeIntervalSince(started) * 1000)
            switch output {
            case let .ran(id, _, _, _, status, timedOut):
                log("llm \(id) \(ms) ms: \(timedOut ? "killed at its timeout" : "exit \(status)")")
            case let .unrun(id, _, why):
                log("llm \(id): not run (\(why))")
            }
            answer(output)
        }
    }

    /// On the open socket, or once one is: a send that fails keeps the output for the next socket.
    func answer(_ output: LLMOutput) {
        guard let socket, fence.isOpen else { return unsent.append(output) }
        let generation = fence.generation
        socket.send(.string(output.message)) { [self] error in
            guard let error else { return }
            queue.async { [self] in
                drop(socket, generation: generation, error.localizedDescription)
                answer(output)
            }
        }
    }

}
