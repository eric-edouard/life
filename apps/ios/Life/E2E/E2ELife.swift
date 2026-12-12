import Wire
import LifeTransport
#if DEBUG
    import Foundation
    import MacLink
    import Synchronization
    import UIKit

    /// A fake Life inside the app, for the end-to-end tests (`LifeE2E`, which launches the app with these arguments):
    ///
    /// - `-e2eScenario <file>`: the scenario (see `E2EScenario`); `-e2eFixtures <dir>`: `fixtures`;
    ///   `-e2eDir <dir>`: where the test and the app meet: the app appends every call to `calls.jsonl`, the test writes
    ///   the number of the scenario's current step to `step`.
    /// - `-e2ePaired <origin>`: starts paired to that fake Life; `-e2eReset`: forgets the pairing and the kept reads first;
    ///   `-e2eOpenURL <link>`: opens a pairing link once the app is up; `-e2eClock <instant>`: the stores' `now` starts there.
    ///
    /// A `URLProtocol` answers every request to `life-<origin>.e2e.test`: the sign-in and `/mcp` (streamed progress,
    /// scripted drops, unreachable steps, repeats of an answer served as Life's `answerWithResult` does, Messaging's held
    /// poll quiet), and a card's or a chat's file.
    /// Nothing here is in a Release build.
    enum E2E {
        /// UserDefaults is thread-safe; the SDK just doesn't mark it Sendable.
        nonisolated(unsafe) private static let defaults = UserDefaults.standard
        nonisolated static let isOn = defaults.string(forKey: "e2eScenario") != nil
        private static let dir = defaults.string(forKey: "e2eDir").map { URL(filePath: $0) }

        /// `-e2eAwayLimit <seconds>`: a return from the background after that long opens on Life (5 minutes outside a
        /// run), so a capture can show the return rule live.
        static let awayLimit = defaults.string(forKey: "e2eAwayLimit").flatMap(TimeInterval.init)

        /// The stores' clock: from the instant `-e2eClock` gives, ticking (a stopped clock dates every read alike, so the
        /// store never sees a newer one).
        static let now: @Sendable () -> Date = {
            let start = defaults.string(forKey: "e2eClock").flatMap { try? Date($0, strategy: .iso8601) }
            let launched = Date()
            return { start.map { $0 + Date().timeIntervalSince(launched) } ?? Date() }
        }()

        /// Before any store opens: the protocol, a clean start, the seeded pairing. Animations off.
        static func install() {
            guard isOn, let dir, let file = defaults.string(forKey: "e2eScenario"),
                let scenario = try? JSONDecoder.json().decode(
                    E2EScenario.self, from: Data(contentsOf: URL(filePath: file)))
            else { return }
            if !defaults.bool(forKey: "e2eKeepAnimations") { UIView.setAnimationsEnabled(false) }
            let fixtures = URL(filePath: defaults.string(forKey: "e2eFixtures") ?? "")
            FakeLife.state.withLock { $0 = FakeLife.Held(scenario: scenario, fixtures: fixtures, dir: dir) }
            MacLinkURLProtocol.protocolsOfTests = [FakeLife.self]
            // The lab's voice clips play a quiet tone (the fixtures' job), so read-along runs with no server.
            ClipAudio.writeTone(job: "11111111-2222-3333-4444-555555555555", seconds: 5)
            let tokens = LifeToken(defaults: AppGroup.defaults)
            if defaults.bool(forKey: "e2eReset") {
                tokens.clear()
                let support = URL.applicationSupportDirectory.appending(path: "lifelog")
                for name in ["life-reads", "life-thread"] {
                    try? FileManager.default.removeItem(at: support.appending(path: name))
                }
            }
            if let origin = defaults.string(forKey: "e2ePaired"), tokens.load() == nil {
                let host = FakeLife.origin(of: origin)
                tokens.save(
                    LifeCredentials(
                        endpoint: LifeEndpoint(
                            origin: host, clientID: "e2e-client", tokenEndpoint: host.appending(path: "token"),
                            resource: host.appending(path: "mcp").absoluteString),
                        tokens: LifeTokens(access: "e2e-access", refresh: "e2e-refresh", expiresAt: .distantFuture)))
            }
        }

        /// Once the stores stand: a link to open, and the test's steps: a new one reads Life again (the app's own
        /// reaction to a change of network path), so a screen shows what the step changed.
        static func start(life: LifeStore) {
            guard isOn, let dir else { return }
            if let link = defaults.string(forKey: "e2eOpenURL").flatMap(URL.init(string:)) {
                Task {
                    try? await Task.sleep(for: .seconds(1))
                    await UIApplication.shared.open(link)
                }
            }
            Task {
                var seen = FakeLife.step(in: dir)
                while !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(100))
                    let step = FakeLife.step(in: dir)
                    guard step != seen else { continue }
                    seen = step
                    await life.refresh()
                }
            }
        }
    }

    /// One flow's script. Steps are cumulative: `up` (the origins that answer) and `reads` (a read tool's fixture) hold
    /// until a later step changes them. `answers` are matched in order, each used once. `expect` is the test's to check.
    struct E2EScenario: Decodable, Sendable {
        struct Step: Decodable, Sendable {
            var up: [String]?
            /// With `up`: the origins that don't answer fail as the phone having no internet, not as the Mac not answering.
            var offline: Bool?
            var reads: [String: String]?
            /// A write tool Life refuses from this step on, with its error text (`change_setting`, `change_local_chat_state`).
            var refuses: [String: String]?
        }
        struct Answer: Decodable, Sendable {
            var ref: String
            var options: [String]
            /// The steps Life reports before its result.
            var progress: [String]?
            /// `before_result`: the connection closes once the progress is sent (the answer was recorded all the same).
            var drop: String?
            /// The result: a fixture under `fixtures/`, or a tool error text.
            var then: String?
            var error: String?
            /// Life's state moves on once it has this answer: the next step begins.
            var advance: Bool?
        }
        var name: String
        var origins: [String: String]
        var steps: [Step]
        var answers: [Answer] = []
        /// What his round button's ask brings back: an answer holding an `items` block of these asks.
        var items: [String] = []
        /// The answer's words before its block (`life:` links to open a page from); by default a line that counts the asks ("Five things wait on you:").
        var text: String?
        /// Seconds between the lines of that answer, which then comes as it is written: a step, its words a few at a time,
        /// then its block (for watching motion).
        var pace: Double?
    }

    // URLProtocol isn't marked Sendable; the system starts and stops each instance from its own threads.
    // URLProtocol requires restating its unchecked conformance; scenario state is protected by its Mutex.
    nonisolated final class FakeLife: URLProtocol, @unchecked Sendable {
        /// Life's lead line over its asks: it counts them (the lab's "Five things wait on you:").
        static func lead(counting count: Int) -> String {
            guard count > 1 else { return "It waits on you." }
            let formatter = NumberFormatter()
            formatter.numberStyle = .spellOut
            formatter.locale = Locale(identifier: "en")
            let number = formatter.string(from: NSNumber(value: count)) ?? "\(count)"
            return "\(number.prefix(1).uppercased() + number.dropFirst()) things wait on you:"
        }

        struct Held {
            let scenario: E2EScenario
            let fixtures: URL
            let dir: URL
            var used: Set<Int> = []
            /// An answered ask's first result: a repeat of the same answer gets it, under any key.
            var answered: [String: String] = [:]
            /// What Settings → Messaging wrote and Life kept: each network's notify level (nil: the default) and each
            /// signal's per network, served by every later `read_chat_list` (`kept(in:)`).
            var notify: [String: String?] = [:]
            var signals: [String: [String: Bool]] = [:]
        }
        static let state = Mutex<Held?>(nil)

        static func origin(of name: String) -> URL {
            URL(string: "https://life-\(name).e2e.test") ?? URL(filePath: "/")
        }
        static func step(in dir: URL) -> Int {
            (try? String(contentsOf: dir.appending(path: "step"), encoding: .utf8))
                .flatMap { Int($0.trimmingCharacters(in: .whitespacesAndNewlines)) } ?? 0
        }

        override class func canInit(with request: URLRequest) -> Bool {
            request.url?.host()?.hasSuffix(".e2e.test") == true
        }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func stopLoading() { Self.note("stopped \(request.url?.path() ?? "")") }
        static func note(_ text: String) {
            guard let dir = state.withLock({ $0?.dir }),
                let data = try? JSONSerialization.data(withJSONObject: ["note": text])
            else { return }
            let file = dir.appending(path: "calls.jsonl")
            if let handle = try? FileHandle(forWritingTo: file) {
                handle.seekToEndOfFile()
                handle.write(data + Data("\n".utf8))
                try? handle.close()
            }
        }

        // MARK: Answering

        private struct Reply {
            var status = 200
            var headers = ["content-type": "application/json"]
            var chunks: [Data] = []
            var failure: URLError.Code?
            var pace: Double?
        }

        private static func json(_ object: Any, status: Int = 200) -> Reply {
            Reply(status: status, chunks: [(try? JSONSerialization.data(withJSONObject: object)) ?? Data()])
        }

        override func startLoading() {
            guard let url = request.url, let host = url.host(), let reply = reply(to: url, host: host) else { return }
            if let failure = reply.failure, reply.chunks.isEmpty {
                client?.urlProtocol(self, didFailWithError: URLError(failure)) ?? ()
                return
            }
            guard
                let response = HTTPURLResponse(
                    url: url, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: reply.headers)
            else { return }
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            for chunk in reply.chunks {
                if let pace = reply.pace { Thread.sleep(forTimeInterval: pace) }
                client?.urlProtocol(self, didLoad: chunk)
            }
            // When a paced answer ended, so a flow can check what reached Life while it was still answering.
            if reply.pace != nil { Self.note("paced answer ended") }
            if let failure = reply.failure {
                client?.urlProtocol(self, didFailWithError: URLError(failure))
            } else {
                client?.urlProtocolDidFinishLoading(self)
            }
        }

        private var body: [String: Any] {
            var data = request.httpBody ?? Data()
            if let stream = request.httpBodyStream {
                stream.open()
                var buffer = [UInt8](repeating: 0, count: 4096)
                while stream.hasBytesAvailable {
                    let n = stream.read(&buffer, maxLength: buffer.count)
                    if n <= 0 { break }
                    data.append(buffer, count: n)
                }
                stream.close()
            }
            return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
        }

        private func form(_ data: Data) -> [String: String] {
            Dictionary(
                String(decoding: data, as: UTF8.self).split(separator: "&").map { pair in
                    let parts = pair.split(separator: "=", maxSplits: 1).map {
                        String($0).removingPercentEncoding ?? ""
                    }
                    return (parts[0], parts.count > 1 ? parts[1] : "")
                }, uniquingKeysWith: { $1 })
        }

        private func reply(to url: URL, host: String) -> Reply? {
            guard let held = Self.state.withLock({ $0 }) else { return nil }
            let name = host.dropFirst("life-".count).split(separator: ".").first.map(String.init) ?? ""
            let step = Self.step(in: held.dir)
            let steps = held.scenario.steps.prefix(step + 1)
            let isUp = steps.last(where: { $0.up != nil })?.up?.contains(name) ?? true
            func log(_ fields: [String: Any]) {
                var line = fields
                line["origin"] = name
                guard let data = try? JSONSerialization.data(withJSONObject: line, options: .sortedKeys) else { return }
                let file = held.dir.appending(path: "calls.jsonl")
                if !FileManager.default.fileExists(atPath: file.path) {
                    FileManager.default.createFile(atPath: file.path, contents: nil)
                }
                if let handle = try? FileHandle(forWritingTo: file) {
                    handle.seekToEndOfFile()
                    handle.write(data + Data("\n".utf8))
                    try? handle.close()
                }
            }
            guard isUp else {
                log(["unreachable": url.path()])
                let isOffline = steps.last(where: { $0.up != nil })?.offline ?? false
                return Reply(failure: isOffline ? .notConnectedToInternet : .cannotConnectToHost)
            }
            let origin = "https://\(host)"
            switch url.path() {
            case "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource":
                return Self.json(["resource": "\(origin)/mcp", "authorization_servers": [origin]])
            case "/.well-known/oauth-authorization-server":
                return Self.json([
                    "authorization_endpoint": "\(origin)/authorize", "token_endpoint": "\(origin)/token",
                    "registration_endpoint": "\(origin)/register",
                ])
            case "/register": return Self.json(["client_id": "e2e-client-\(name)"], status: 201)
            case "/authorize":
                let fields = form(request.httpBody ?? Data(request.httpBodyStream.flatMap(Self.read) ?? Data()))
                let isRight = fields["pairing"] == held.scenario.origins[name]
                log(["authorize": isRight ? "approved" : "wrong_code"])
                guard isRight else { return Reply(headers: ["content-type": "text/html"], chunks: [Data("pair".utf8)]) }
                return Reply(
                    status: 302,
                    headers: ["location": "http://127.0.0.1/life-app?code=e2e-code&state=\(fields["state"] ?? "")"])
            case "/token":
                log(["token": "issued"])
                return Self.json([
                    "access_token": "e2e-access-\(name)", "refresh_token": "e2e-refresh-\(name)", "expires_in": 3600,
                ])
            case "/mcp": return tool(held: held, step: step, steps: Array(steps), log: log)
            case let path where path.hasPrefix("/files/dec_"):
                // A card's file: one made-up PDF for any of them.
                log(["file": path])
                let pdf = try? Data(contentsOf: held.fixtures.appending(path: "e2e/files/sample.pdf"))
                return pdf.map { Reply(headers: ["content-type": "application/pdf"], chunks: [$0]) }
                    ?? Self.json([:], status: 404)
            case let path where path.hasPrefix("/chat-files/"):
                // A chat's file, in any form: one made-up picture for all of them.
                log(["chatFile": path])
                let picture = try? Data(
                    contentsOf: held.fixtures.appending(path: "design/pictures/04f62921efb80bf5e97b0bb91b04e881.jpg"))
                return picture.map { Reply(headers: ["content-type": "image/jpeg"], chunks: [$0]) }
                    ?? Self.json([:], status: 404)
            default: return Self.json([:], status: 404)
            }
        }

        private static func read(_ stream: InputStream) -> Data {
            var data = Data()
            stream.open()
            var buffer = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable {
                let n = stream.read(&buffer, maxLength: buffer.count)
                if n <= 0 { break }
                data.append(buffer, count: n)
            }
            stream.close()
            return data
        }

        /// A fixture under `fixtures/` (`wire/life/`: a server test's; `e2e/`: hand-made). One naming a `base` holds only
        /// what differs from that read: its keys replace the base's, its `items` replace the base's of the same id (the
        /// others follow), and its `without` ids leave the base's items out.
        private func fixture(_ path: String, in held: Held) -> String {
            func text(_ path: String) -> String? {
                try? String(contentsOf: held.fixtures.appending(path: path), encoding: .utf8)
            }
            guard var read = text(path).flatMap(Self.object), let base = read.removeValue(forKey: "base") as? String,
                let under = text(base).flatMap(Self.object)
            else { return text(path) ?? "{}" }
            let own = read["items"] as? [[String: Any]] ?? []
            let id = { (item: [String: Any]) in "\(item["id"] ?? item["ref"] ?? "")" }
            let without = Set(read.removeValue(forKey: "without") as? [String] ?? [])
            let ownIds = Set(own.map(id))
            let kept = (under["items"] as? [[String: Any]] ?? []).filter {
                !without.contains(id($0)) && !ownIds.contains(id($0))
            }
            read["items"] = kept + own
            let whole = under.merging(read) { $1 }
            return String(decoding: (try? JSONSerialization.data(withJSONObject: whole)) ?? Data(), as: UTF8.self)
        }

        /// A Settings → Messaging or info sheet write (`change_setting` of `messaging.<signal>`, a notify pick's
        /// `change_local_chat_state`, a chat's, a person's or a network's): the step's refusal, else kept, answered in its
        /// recorded fixture's shape with what Life now keeps. Nil: another call.
        private func settingWrite(
            _ tool: String, _ arguments: [String: Any], held: Held, steps: [E2EScenario.Step]
        ) -> (text: String, isError: Bool)? {
            let messaging = tool == "change_setting" ? Self.signalChanges(arguments) : nil
            let scopes =
                tool == "change_local_chat_state" && arguments.keys.contains("notify") ? Self.scopes(arguments) : nil
            let source = arguments["source"] as? String
            guard messaging != nil || scopes != nil else { return nil }
            if let refusal = steps.reversed().compactMap({ $0.refuses?[tool] }).first { return (refusal, true) }
            let level = arguments["notify"] as? String
            let signals = Self.state.withLock { now -> [String: [String: Bool]] in
                for (signal, sources) in messaging ?? [:] { now?.signals[signal, default: [:]].merge(sources) { $1 } }
                if let source { now?.notify[source] = .some(level) }
                return now?.signals ?? [:]
            }
            let answer: Any
            if let messaging {
                answer = messaging.keys.map {
                    ["default": [String: Bool](), "key": "messaging.\($0)", "value": signals[$0] ?? [:]]
                }
            } else {
                var marks = Self.object(fixture("wire/life/change_local_chat_state_source.json", in: held)) ?? [:]
                marks["marks"] = (scopes ?? []).map { ["scope": $0, "notify": level.map { $0 as Any } ?? NSNull()] }
                answer = marks
            }
            return (
                String(decoding: (try? JSONSerialization.data(withJSONObject: answer)) ?? Data(), as: UTF8.self), false
            )
        }

        /// A `change_local_chat_state`' scopes as its answer names them: its network, its person, or each of its chats.
        private static func scopes(_ arguments: [String: Any]) -> [String] {
            if let scope = (arguments["source"] ?? arguments["person"]) as? String { return [scope] }
            return (arguments["chats"] as? [[String: Any]] ?? []).compactMap { $0["chat"] as? String }
        }

        /// A `change_setting`'s `messaging.<signal>` changes, by signal then source; nil when it names none.
        private static func signalChanges(_ arguments: [String: Any]) -> [String: [String: Bool]]? {
            let changes = (arguments["changes"] as? [[String: Any]] ?? []).compactMap {
                change -> (String, [String: Bool])? in
                guard let key = change["key"] as? String, key.hasPrefix("messaging."),
                    let value = change["value"] as? [String: Bool]
                else { return nil }
                return (String(key.dropFirst("messaging.".count)), value)
            }
            return changes.isEmpty ? nil : Dictionary(changes) { $1 }
        }

        /// A chat list read with what Settings → Messaging wrote here over its networks' notify and signals.
        private static func kept(in read: String) -> String {
            let (notify, signals) = state.withLock { ($0?.notify ?? [:], $0?.signals ?? [:]) }
            guard var list = object(read), var reach = list["networkReach"] as? [[String: Any]] else { return read }
            for i in reach.indices {
                guard let source = reach[i]["source"] as? String else { continue }
                if let level = notify[source] { reach[i]["notify"] = level.map { $0 as Any } ?? NSNull() }
                var on = reach[i]["signals"] as? [String: Bool] ?? [:]
                for (signal, sources) in signals { if let isOn = sources[source] { on[signal] = isOn } }
                reach[i]["signals"] = on
            }
            list["networkReach"] = reach
            return String(decoding: (try? JSONSerialization.data(withJSONObject: list)) ?? Data(), as: UTF8.self)
        }

        private static func object(_ text: String) -> [String: Any]? {
            try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
        }

        private static func message(_ result: String, isError: Bool = false) -> String {
            let content = [["type": "text", "text": result]]
            let object: [String: Any] = [
                "jsonrpc": "2.0", "id": 1, "result": ["content": content, "isError": isError],
            ]
            return String(decoding: (try? JSONSerialization.data(withJSONObject: object)) ?? Data(), as: UTF8.self)
        }

        private static func progress(_ token: String, _ line: Any) -> String {
            let text = String(decoding: (try? JSONSerialization.data(withJSONObject: line)) ?? Data(), as: UTF8.self)
            let object: [String: Any] = [
                "jsonrpc": "2.0", "method": "notifications/progress",
                "params": ["progressToken": token, "progress": 1, "message": text],
            ]
            return String(decoding: (try? JSONSerialization.data(withJSONObject: object)) ?? Data(), as: UTF8.self)
        }

        private static func stream(_ events: [String], then failure: URLError.Code? = nil, pace: Double? = nil) -> Reply
        {
            Reply(
                headers: ["content-type": "text/event-stream"],
                chunks: events.map { Data("data: \($0)\n\n".utf8) }, failure: failure, pace: pace)
        }

        /// A held `events/poll`: no news after a short hold, never an error (a refused poll would read the list again
        /// and poll on a loop). Its shape is the server test's (`events_poll_chat_changed.json`), with no events.
        private static func heldPoll(held: Held, log: ([String: Any]) -> Void) -> Reply {
            log(["poll": "chat.changed"])
            let read =
                (try? Data(contentsOf: held.fixtures.appending(path: "wire/life/events_poll_chat_changed.json")))
                .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
            let quiet = read.merging(["events": [Any](), "hasMore": false]) { $1 }
            var reply = json(["jsonrpc": "2.0", "id": 1, "result": quiet])
            reply.pace = 2
            return reply
        }

        /// One `tools/call`.
        private func tool(
            held: Held, step: Int, steps: [E2EScenario.Step], log: ([String: Any]) -> Void
        ) -> Reply {
            let message = body
            let params = message["params"] as? [String: Any] ?? [:]
            if message["method"] as? String == "events/poll" { return Self.heldPoll(held: held, log: log) }
            let tool = params["name"] as? String ?? ""
            let arguments = params["arguments"] as? [String: Any] ?? [:]
            let meta = params["_meta"] as? [String: Any] ?? [:]
            let token = meta["progressToken"] as? String
            let key = meta["life/answerKey"] as? String
            func ended(_ text: String, isError: Bool = false, lines: [Any] = [], pace: Double? = nil) -> Reply {
                guard let token else { return Reply(chunks: [Data(Self.message(text, isError: isError).utf8)]) }
                return Self.stream(
                    lines.map { Self.progress(token, $0) } + [Self.message(text, isError: isError)], pace: pace)
            }
            if let write = settingWrite(tool, arguments, held: held, steps: steps) {
                log(["tool": tool, "outcome": write.isError ? "refused" : "kept"])
                return ended(write.text, isError: write.isError)
            }
            switch tool {
            case "answer_request_for_owner":
                let ref = arguments["ref"] as? String ?? ""
                let options = arguments["options"] as? [String] ?? []
                let reply: (text: String, isError: Bool, lines: [Any], drop: Bool, outcome: String, advances: Bool)? =
                    Self.state.withLock { held in
                        guard var now = held else { return nil }
                        defer { held = now }
                        if let first = now.answered[ref] {
                            return (first, false, [], false, "repeat", true)
                        }
                        let scenario = now.scenario
                        guard
                            let at = scenario.answers.indices.first(where: {
                                !now.used.contains($0) && scenario.answers[$0].ref == ref
                                    && scenario.answers[$0].options == options
                            })
                        else { return nil }
                        now.used.insert(at)
                        let answer = scenario.answers[at]
                        let steps = answer.progress ?? []
                        let lines: [Any] =
                            steps.isEmpty ? [] : [["plan": steps, "limitSeconds": 45]] + steps.map { ["step": $0] }
                        let text =
                            answer.error ?? answer.then.flatMap {
                                try? String(contentsOf: now.fixtures.appending(path: $0), encoding: .utf8)
                            } ?? "{}"
                        if answer.error == nil, text.contains("\"state\": \"answered\"") { now.answered[ref] = text }
                        return (
                            text, answer.error != nil, lines, answer.drop == "before_result",
                            answer.error != nil
                                ? "refused"
                                : answer.drop != nil
                                    ? "dropped" : answer.then?.contains("not_sent") == true ? "not_sent" : "answered",
                            answer.advance == true
                        )
                    }
                log([
                    "tool": tool, "ref": ref, "options": options, "key": key ?? "",
                    "undo": arguments["undo"] as? Bool ?? false, "rate": arguments["rate"] as? String ?? "",
                    "person": arguments["person"] as? String ?? "",
                    "outcome": reply?.outcome ?? "unmatched",
                ])
                if reply?.advances == true {
                    try? String(step + 1).write(to: held.dir.appending(path: "step"), atomically: true, encoding: .utf8)
                }
                guard let reply else { return Self.stream([Self.message("No scripted answer.", isError: true)]) }
                if reply.drop, let token {
                    return Self.stream(reply.lines.map { Self.progress(token, $0) }, then: .networkConnectionLost)
                }
                return ended(reply.text, isError: reply.isError, lines: reply.lines)
            case "ask_life":
                guard let words = arguments["words"] as? String else {
                    return ended(#"{"kind":"reply","entry":0,"text":"","refs":[],"acts":[]}"#)
                }
                log(["tool": tool, "words": words])
                let blocks =
                    held.scenario.items.isEmpty
                    ? ""
                    : "\n\n```life:items\n"
                        + (String(
                            decoding: (try? JSONSerialization.data(withJSONObject: held.scenario.items)) ?? Data(),
                            as: UTF8.self)) + "\n```"
                let lead = held.scenario.text ?? Self.lead(counting: held.scenario.items.count)
                let text = lead + blocks
                let reply: [String: Any] = [
                    "kind": "reply", "entry": 1, "text": text, "refs": held.scenario.items, "acts": [],
                ]
                let spokenWords = lead.split(separator: " ").map(String.init)
                let spoken: [[String: Any]] =
                    held.scenario.pace == nil
                    ? []
                    : stride(from: 0, to: spokenWords.count, by: 4).map {
                        [
                            "kind": "words",
                            "text": spokenWords[$0..<min($0 + 4, spokenWords.count)].joined(separator: " ") + " ",
                        ]
                    }
                let lines: [[String: Any]] = [["kind": "step", "verb": "Reading", "what": "your asks"]] + spoken
                return ended(
                    String(decoding: (try? JSONSerialization.data(withJSONObject: reply)) ?? Data(), as: UTF8.self),
                    lines: lines, pace: held.scenario.pace)
            default:
                let path = steps.reversed().compactMap { $0.reads?[tool] }.first
                let read = path.map { fixture($0, in: held) } ?? "{}"
                let text = tool == "read_chat_list" ? Self.kept(in: read) : read
                log(["tool": tool, "bytes": text.utf8.count])
                return ended(text)
            }
        }
    }
#endif
