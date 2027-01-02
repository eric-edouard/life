import Wire
import LifeTransport
import SwiftUI
#if DEBUG
    import CryptoKit
    import LifeActions
    import LifeReadState
    import LifeUI
    import Foundation
    import LifeWire
    import MacLink
    import ServerAPI
    import Sharing
    import Synchronization
    import UIKit

    /// A fake Life inside the app, for the end-to-end tests (`LifeE2E`, which launches the app with these arguments):
    ///
    /// - `-e2eScenario <file>`: the scenario (see `E2EScenario`); `-e2eFixtures <dir>`: `fixtures`;
    ///   `-e2eDir <dir>`: where the test and the app meet: the app appends every call to `calls.jsonl`, the test writes
    ///   the number of the scenario's current step to `step`.
    /// - `-e2ePaired <origin>`: starts paired to that fake Life; `-e2eReset`: forgets the pairing and the kept reads first;
    ///   `-e2eShare now|away`: a picture, a text file and a link wait as if just shared from another app, from the
    ///   launch or each time the app goes to the background;
    ///   `-e2eOpenURL <link>`: opens a pairing link once the app is up; `-e2eClock <instant>`: the stores' `now` starts there.
    ///
    /// A `URLProtocol` answers every request to `life-<origin>.e2e.test`: the sign-in and `/mcp` (streamed progress,
    /// scripted drops, unreachable steps, repeats of an answer served as Life's `answerWithResult` does, Messaging's held
    /// poll quiet), and a card's or a chat's file.
    /// Nothing here is in a Release build.
    enum E2E {
        /// UserDefaults is thread-safe; the SDK just doesn't mark it Sendable.
        nonisolated(unsafe) private static let defaults = UserDefaults.standard
        nonisolated static let isOn: Bool =
            ProcessInfo.processInfo.arguments.contains { $0.hasPrefix("-e2e") }
            || defaults.string(forKey: "e2eScenario") != nil
            || defaults.string(forKey: "e2eDir") != nil
            || defaults.string(forKey: "e2ePaired") != nil
            || defaults.bool(forKey: "e2eReset")
        private static let dir = defaults.string(forKey: "e2eDir").map { URL(filePath: $0) }
        /// Longer than the fixtures' recordings (the conversation plays about 40 s).
        private static let voiceToneSeconds = 60

        /// `-e2eAwayLimit <seconds>`: a return from the background after that long opens on Life (5 minutes outside a
        /// run), so a capture can show the return rule live.
        internal static let awayLimit: TimeInterval? = defaults.string(forKey: "e2eAwayLimit").flatMap(
            TimeInterval.init)

        /// The stores' clock: from the instant `-e2eClock` gives, ticking (a stopped clock dates every read alike, so the
        /// store never sees a newer one).
        nonisolated internal static let now: @Sendable () -> Date = {
            let start = UserDefaults.standard.string(forKey: "e2eClock").flatMap { try? Date($0, strategy: .iso8601) }
            let launched = Date()
            return { start.map { $0 + Date().timeIntervalSince(launched) } ?? Date() }
        }()

        private static var pendingOpenURL: URL?

        /// Consumes `-e2eOpenURL` once `RootView` is active, routing it through the same link handler as `.onOpenURL`.
        internal static func takeOpenURL() -> URL? {
            defer { pendingOpenURL = nil }
            return pendingOpenURL
        }

        /// `-e2eFaceID YES`: the computer password lives in memory and Face ID is the test's (`E2EFaceID`).
        internal static func macPassword() -> MacPassword? {
            guard let dir, defaults.bool(forKey: "e2eFaceID") else { return nil }
            let face = E2EFaceID(dir: dir)
            return MacPassword(items: face, hasBiometry: { true }, authenticate: { _ in face.ask() })
        }

        /// The same made-up Face ID, in front of giving this iPhone the key.
        internal static func unlockDevice() -> UnlockStore.Device? {
            guard let dir, defaults.bool(forKey: "e2eFaceID") else { return nil }
            let face = E2EFaceID(dir: dir)
            return .init(hasBiometry: { true }, look: { _ in face.ask() ? .passed : .cancelled })
        }

        /// The same made-up Keychain for one payment card.
        internal static func savedCards() -> SavedCards? {
            guard let dir, defaults.bool(forKey: "e2eFaceID") else { return nil }
            return SavedCards(items: E2EFaceID(dir: dir), hasPasscode: { true })
        }

        /// Before any store opens: the protocol, a clean start, the seeded pairing. Animations off.
        /// Fails closed whenever any E2E argument is set: network isolation is installed first, and missing or
        /// malformed scenario configuration clears saved credentials rather than falling back to live pairing.
        internal static func install() {
            guard isOn else { return }
            FakeLife.state.withLock { $0 = nil }
            pendingOpenURL = nil
            E2EReplay.reset()
            try? FileManager.default.removeItem(at: AppGroup.shares)
            MacLinkURLProtocol.protocolsOfTests = [FakeLife.self]
            URLProtocol.registerClass(FakeLife.self)
            DeviceToken.app.clear()
            let tokens = LifeStore.appTokens()
            let hasLivePairing: Bool =
                tokens.load().map { $0.endpoint.origin.host()?.hasSuffix(".e2e.test") != true } ?? false
            if defaults.bool(forKey: "e2eReset") || hasLivePairing {
                clearSavedState(tokens, removeCaches: true)
            }
            guard let dir, let file = defaults.string(forKey: "e2eScenario"),
                let (rawScenario, scenario) = readScenario(at: file)
            else {
                clearSavedState(tokens, removeCaches: true)
                return
            }
            E2EReplay.load(from: rawScenario)
            if !defaults.bool(forKey: "e2eKeepAnimations") {
                UIView.setAnimationsEnabled(false)
            } else {
                StillnessRecorder.start(into: dir.appending(path: "frames.jsonl"))
            }
            let fixtures = URL(filePath: defaults.string(forKey: "e2eFixtures") ?? "")
            FakeLife.state.withLock { $0 = FakeLife.Held(scenario: scenario, fixtures: fixtures, dir: dir) }
            // The lab's voice clips play a quiet tone (the fixtures' job), so read-along runs with no server.
            ClipAudio.writeTone(job: "11111111-2222-3333-4444-555555555555", seconds: 5)
            seedPairing(tokens)
            pendingOpenURL = defaults.string(forKey: "e2eOpenURL").flatMap(URL.init(string:))
            switch defaults.string(forKey: "e2eShare") {
            case "now": seedShare()
            case "away":
                NotificationCenter.default.addObserver(
                    forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
                ) { _ in MainActor.assumeIsolated { seedShare() } }
            default: break
            }
            if scenario.voice != nil { seedVoiceServer() }
        }

        private static func seedShare() {
            let picture = UIGraphicsImageRenderer(size: CGSize(width: 600, height: 400)).pngData { context in
                UIColor.systemTeal.setFill()
                context.fill(CGRect(x: 0, y: 0, width: 600, height: 400))
            }
            do {
                let draft = try SharedInbox(folder: AppGroup.shares).begin(now: .now)
                for (index, file) in [("Beach.png", picture), ("notes.txt", Data("Made up".utf8))].enumerated() {
                    let url = URL.temporaryDirectory.appending(path: file.0)
                    try file.1.write(to: url)
                    try draft.add(url, at: index, named: nil)
                }
                _ = try draft.finish(words: ["https://a.test/trip"])
            } catch {
                assertionFailure("The made-up share could not be written: \(error)")
            }
        }

        private static func readScenario(at file: String) -> (Data, E2EScenario)? {
            do {
                let rawScenario: Data = try Data(contentsOf: URL(filePath: file))
                let scenario: E2EScenario = try JSONDecoder.json().decode(E2EScenario.self, from: rawScenario)
                return (rawScenario, scenario)
            } catch {
                return nil
            }
        }

        private static func clearSavedState(_ tokens: LifeToken, removeCaches: Bool) {
            tokens.clear()
            DeviceToken.app.clear()
            guard removeCaches else { return }
            // Setup another flow left halfway would cover the chat.
            UserDefaults.standard.removeObject(forKey: Onboarding.key)
            HostUpdates().reset()
            let support = URL.applicationSupportDirectory.appending(path: "lifelog")
            for name in ["life-reads", "life-thread"] {
                try? FileManager.default.removeItem(at: support.appending(path: name))
            }
        }

        /// `-e2eMacLink YES`: over an encrypted link, which the fake Life answers in place of.
        private static func seedPairing(_ tokens: LifeToken) {
            guard let origin = defaults.string(forKey: "e2ePaired"), tokens.load() == nil else { return }
            let host: URL = FakeLife.origin(of: origin)
            _ = tokens.save(
                LifeCredentials(
                    endpoint: LifeEndpoint(
                        origin: host, clientID: "e2e-client", tokenEndpoint: host.appending(path: "token"),
                        resource: host.appending(path: "mcp").absoluteString,
                        macLink: defaults.bool(forKey: "e2eMacLink")
                            ? MacLinkAddress(
                                mac: String(repeating: "a", count: 64), relay: "https://relay.e2e.test") : nil),
                    tokens: LifeTokens(access: "e2e-access", refresh: "e2e-refresh", expiresAt: .distantFuture)))
        }

        /// `voice`: paired to the fake voice server too (`Life origin`), whose cited recordings play the fixtures'
        /// job, a quiet tone already on the phone.
        private static func seedVoiceServer() {
            guard let endpoint = LifeStore.appTokens().load()?.endpoint else { return }
            _ = DeviceToken.app.pair(Pairing(server: endpoint.origin.appending(path: "voice")))
            ClipAudio.writeTone(job: "00000000-0000-4000-8000-000000000003", seconds: voiceToneSeconds)
        }

        /// How often a new step has rebuilt the card's answers (`-e2eRebuildCards YES`).
        @Observable internal final class Rebuilds { var count = 0 }
        internal static let rebuilds = Rebuilds()

        /// Builds its view anew when `rebuilds` moves, as SwiftUI may at any time: what the card keeps stays, what the
        /// view itself keeps is gone. No card change in the simulator does it.
        internal struct Rebuilt: ViewModifier {
            func body(content: Content) -> some View { content.id(rebuilds.count) }
        }

        /// Once the stores stand: the test's steps: a new one reads Life again (the app's own reaction to a change of
        /// network path), so a screen shows what the step changed.
        internal static func start(life: LifeStore) {
            guard isOn, let dir, FakeLife.state.withLock({ $0 != nil }) else { return }
            E2ELiveVoice.configureIfRequested(life)
            Task {
                var seen = FakeLife.step(in: dir)
                while !Task.isCancelled {
                    try? await Task.sleep(for: .milliseconds(100))
                    let step = FakeLife.step(in: dir)
                    guard step != seen else { continue }
                    seen = step
                    if defaults.bool(forKey: "e2eHeyLife") { E2EHeyLife.reach(step, on: life.thread) }
                    await life.refresh()
                    if defaults.bool(forKey: "e2eRebuildCards") { rebuilds.count += 1 }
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
            /// The app opened on the thread: Life says its first message, and the next step begins.
            var speaksFirst: Bool?
        }
        struct Answer: Decodable, Sendable {
            var ref: String
            var options: [String]
            /// His "Change something…" or quick edit's words (`revise`): the answer matches only that change.
            var revise: String?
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
        /// `"voice": {}`: the fake voice server is paired. `clip`: the fixture a cited turn's clip is, when not the wire's.
        internal struct VoiceServer: Decodable, Sendable {
            internal var pendant: String?
            internal var clip: String?
            internal var ownerVoice: String?
        }
        var name: String
        var origins: [String: String]
        var steps: [Step]
        var answers: [Answer] = []
        /// What his round button's ask brings back: an answer holding an `items` block of these asks.
        var items: [String] = []
        /// The answer's words before its block (`life:` links to open a page from); by default a line that counts the asks ("Five things wait on you:").
        var text: String?
        /// Life's answers to what he says after his first words, in order; the last one stands for the rest.
        internal var replies: [String]?
        /// Also paired to the fake voice server (`Life origin`), which answers a cited turn and conversation from
        /// the server's wire fixtures (`turn-clip`, `conversation`).
        internal var voice: VoiceServer?
        /// Seconds between the lines of that answer, which then comes as it is written: a step, its words a few at a time,
        /// then its block (for watching motion).
        var pace: Double?
        /// Seconds a read tool takes to answer, by tool, so a run can look at a screen while it loads.
        var slow: [String: Double]?
        /// Seconds a poll with no news is held (2 by default): short where a flow times each read to the tenth.
        internal var pollPace: Double?
        var steerWords: String?
        /// Life's own answer to the steered words, given while the answer under way goes on.
        internal var steerAnswer: String?
        /// Steps Life goes on with after its first words, for his next message to come meanwhile.
        internal var stepsAfterWords: Int?
        /// His first words are interrupted; his Continue is answered.
        internal var isInterrupted: Bool?
    }

    /// The fake computer password item (or payment card) and the Face ID in front of it: each ask is logged, and cancelled while the
    /// test's `faceid` file says `cancel`.
    nonisolated final class E2EFaceID: SavedLoginItems {
        private let dir: URL
        private let kept = Mutex<(link: String, password: Data)?>(nil)

        init(dir: URL) { self.dir = dir }

        func ask() -> Bool {
            FakeLife.append(["faceID": true], to: dir.appending(path: "calls.jsonl"))
            return (try? String(contentsOf: dir.appending(path: "faceid"), encoding: .utf8)) != "cancel"
        }

        func add(_ item: [String: Any]) -> OSStatus {
            guard let link = item[kSecAttrAccount as String] as? String,
                let password = item[kSecValueData as String] as? Data
            else { return errSecParam }
            kept.withLock { $0 = (link, password) }
            return errSecSuccess
        }

        func update(_ query: [String: Any], with changes: [String: Any]) -> OSStatus { errSecUnimplemented }

        func delete(_ query: [String: Any]) -> OSStatus {
            kept.withLock { $0 = nil }
            return errSecSuccess
        }

        func copyMatching(_ query: [String: Any]) -> (OSStatus, AnyObject?) {
            guard let item = kept.withLock({ $0 }) else { return (errSecItemNotFound, nil) }
            guard query[kSecReturnData as String] != nil else {
                return (
                    errSecSuccess,
                    [
                        [
                            kSecAttrAccount as String: item.link,
                            kSecValuePersistentRef as String: Data(item.link.utf8),
                        ]
                    ] as AnyObject
                )
            }
            return ask() ? (errSecSuccess, item.password as AnyObject) : (errSecUserCanceled, nil)
        }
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

        private struct Reply: Sendable {
            var status = 200
            var headers = ["content-type": "application/json"]
            var chunks: [Data] = []
            var failure: URLError.Code?
            var pace: Double?
            /// What Life's state does as a paced answer's last line goes, as his computer does once the send went.
            var beforeLast: (@Sendable () -> Void)?
        }

        struct Held {
            let scenario: E2EScenario
            let fixtures: URL
            let dir: URL
            var used: Set<Int> = []
            /// An answered ask's first result: a repeat of the same answer gets it, under any key.
            var answered: [String: String] = [:]
            /// The keys of his asks so far, in order: a scenario's `replies` go by it.
            var askKeys: [String] = []
            /// What Settings’ Messaging networks wrote and Life kept: each network's notify level (nil: the default) and each
            /// signal's per network, served by every later `read_chat_list` (`kept(in:)`).
            var notify: [String: String?] = [:]
            var signals: [String: [String: Bool]] = [:]
            var pluginEnabled: [String: Bool] = [:]
        }
        static let state = Mutex<Held?>(nil)
        private static let notFound = 404

        static func origin(of name: String) -> URL {
            URL(string: "https://life-\(name).e2e.test") ?? URL(filePath: "/")
        }
        /// A file's bytes; nil when it isn't there (a step or a status the test has not written, a fixture nobody made).
        private static func contents(of file: URL) -> Data? {
            do { return try Data(contentsOf: file) } catch { return nil }
        }
        static func step(in dir: URL) -> Int {
            contents(of: dir.appending(path: "step"))
                .flatMap { Int(String(decoding: $0, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)) }
                ?? 0
        }
        /// The test's `held` file is there: what comes slowly waits until the test takes it away.
        private static func isHeld() -> Bool {
            state.withLock { $0?.dir }.flatMap { contents(of: $0.appending(path: "held")) } != nil
        }
        private static func advance(from step: Int, in dir: URL) {
            do {
                try String(step + 1).write(to: dir.appending(path: "step"), atomically: true, encoding: .utf8)
            } catch {
                // The test already took its folder away: no one reads the step any more.
            }
        }

        override class func canInit(with request: URLRequest) -> Bool {
            E2E.isOn || request.url?.host()?.hasSuffix(".e2e.test") == true
        }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        private let delivery: Mutex<Task<Void, Never>?> = .init(nil)
        override func stopLoading() {
            delivery.withLock { $0?.cancel() }
            Self.note("stopped \(request.url?.path() ?? "")")
        }
        static func note(_ text: String) {
            guard let dir = state.withLock({ $0?.dir }) else { return }
            append(["note": text], to: dir.appending(path: "calls.jsonl"))
        }
        static func append(_ line: [String: Any], to file: URL) {
            do {
                let handle = try FileHandle(forWritingTo: file)
                try handle.seekToEnd()
                try handle.write(contentsOf: data(of: line) + Data("\n".utf8))
                try handle.close()
            } catch {
                // No call was logged yet, or the test already took its folder away: there is no log to add to.
            }
        }

        // MARK: Answering

        private static func json(_ object: Any, status: Int = 200) -> Reply {
            Reply(status: status, chunks: [data(of: object)])
        }
        /// An answer or a log line as JSON. One that can't be written is a mistake in this fake: the run stops on it.
        private static func data(of object: Any) -> Data {
            do {
                return try JSONSerialization.data(withJSONObject: object, options: .sortedKeys)
            } catch {
                preconditionFailure("The fake Life made something that is not JSON: \(error)")
            }
        }
        private static func text(_ object: Any) -> String { String(decoding: data(of: object), as: UTF8.self) }

        override func startLoading() {
            guard let url = request.url, let host = url.host() else {
                client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
                return
            }
            let reply: Reply = reply(to: url, host: host)
            if let failure = reply.failure, reply.chunks.isEmpty {
                client?.urlProtocol(self, didFailWithError: URLError(failure)) ?? ()
                return
            }
            guard
                let response = HTTPURLResponse(
                    url: url, statusCode: reply.status, httpVersion: "HTTP/1.1", headerFields: reply.headers)
            else { return }
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            guard let pace = reply.pace else {
                for chunk in reply.chunks { client?.urlProtocol(self, didLoad: chunk) }
                finish(reply)
                return
            }
            // Never block URLProtocol's loading queue. A second ask can arrive mid-answer.
            let paced: Task<Void, Never> = Task { @Sendable [self, reply, pace] in
                for (index, chunk) in reply.chunks.enumerated() {
                    do {
                        try await Task.sleep(for: .seconds(pace))
                        while Self.isHeld() {
                            // A blank line, so the app never takes the wait for a computer gone silent.
                            client?.urlProtocol(self, didLoad: Data("\n".utf8))
                            try await Task.sleep(for: .milliseconds(100))
                        }
                    } catch { return }
                    if index == reply.chunks.count - 1 { reply.beforeLast?() }
                    client?.urlProtocol(self, didLoad: chunk)
                }
                // A long poll has a delay too, but is not an answer.
                if reply.headers["content-type"] == "text/event-stream" { Self.note("paced answer ended") }
                finish(reply)
            }
            delivery.withLock { $0 = paced }
        }

        private func finish(_ reply: Reply) {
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
            return Self.object(data) ?? [:]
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

        private func reply(to url: URL, host: String) -> Reply {
            guard let held = Self.state.withLock({ $0 }) else { return Reply(failure: .cannotConnectToHost) }
            let name = host.dropFirst("life-".count).split(separator: ".").first.map(String.init) ?? ""
            let step = Self.step(in: held.dir)
            let steps = held.scenario.steps.prefix(step + 1)
            let isUp = steps.last(where: { $0.up != nil })?.up?.contains(name) ?? true
            func log(_ fields: [String: Any]) {
                var line = fields
                line["origin"] = name
                let file = held.dir.appending(path: "calls.jsonl")
                if !FileManager.default.fileExists(atPath: file.path) {
                    FileManager.default.createFile(atPath: file.path, contents: nil)
                }
                Self.append(line, to: file)
            }
            guard host.hasSuffix(".e2e.test") else {
                log(["blocked_external_host": host, "path": url.path()])
                return Reply(failure: .cannotConnectToHost)
            }
            guard isUp else {
                log(["unreachable": url.path()])
                let isOffline = steps.last(where: { $0.up != nil })?.offline ?? false
                return Reply(failure: isOffline ? .notConnectedToInternet : .cannotConnectToHost)
            }
            if url.path().hasPrefix("/voice/"),
                let local = URL(string: String(url.absoluteString.replacingOccurrences(of: "/voice/", with: "/")))
            {
                return Self.voiceReply(to: local, held: held, log: log)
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
            case "/status/overview":
                guard let data = Self.contents(of: held.fixtures.appending(path: "overview/everything.json")) else {
                    return Reply(status: 404)
                }
                return Reply(headers: ["content-type": "application/json"], chunks: [data])
            // The computer's update status, as the run last wrote it: a screen walks through an update live.
            case "/host-update":
                let status = held.dir.appending(path: "host-update.json")
                if request.httpMethod == "POST" {
                    let body = request.httpBody ?? Data(request.httpBodyStream.flatMap(Self.read) ?? Data())
                    log(["hostUpdate": Self.object(body) ?? [:]])
                    return Reply(status: 202)
                }
                guard let body = Self.contents(of: status) else { return Reply(status: 404) }
                let range = UserDefaults.standard.string(forKey: "e2eHostProtocol") ?? "1-1"
                return Reply(headers: ["content-type": "application/json", "Life-Protocol": range], chunks: [body])
            // Backup from the phone: the folders the server's test wrote, then a made-up key, never logged.
            case "/backup":
                return Self.contents(of: held.fixtures.appending(path: "wire/life/backup.json")).map {
                    Reply(headers: ["content-type": "application/json"], chunks: [$0])
                } ?? Reply(status: 404)
            case "/backup/start":
                log(["backup": "started"])
                return Self.json(["key": "made-up-backup-key"])
            case "/backup/key-saved":
                let fields = Self.object(request.httpBody ?? Data(request.httpBodyStream.flatMap(Self.read) ?? Data()))
                let keyId = fields?["keyId"] as? String ?? ""
                guard BackupKeys.isValidID(keyId) else {
                    return Reply(status: 409, chunks: [Data("Invalid backup key ID".utf8)])
                }
                log(["backup": "key_saved", "keyId": keyId])
                return Self.json(["isKeyUnsaved": false])
            case "/recovery-key":
                return Self.json(["key": "made-up-backup-key"])
            case "/computer-sign-in":
                return Self.contents(of: held.fixtures.appending(path: "wire/life/computer-sign-in.json")).map {
                    Reply(chunks: [$0])
                } ?? Reply(status: 404)
            // The page is the run's own (`sign-in-page`, a URL the test serves); without one, the computer keeps it.
            case "/computer-sign-in/start":
                let page = Self.contents(of: held.dir.appending(path: "sign-in-page"))
                    .flatMap { String(bytes: $0, encoding: .utf8) }
                log(["computerSignIn": "started"])
                guard let page else { return Self.json(["atComputer": true]) }
                return Self.json(["flow": "made-up-flow", "url": page.trimmingCharacters(in: .whitespacesAndNewlines)])
            case "/computer-sign-in/finish":
                let fields = Self.object(request.httpBody ?? Data(request.httpBodyStream.flatMap(Self.read) ?? Data()))
                // Made-up values only reach this fake: the test reads where the page ended.
                log(["computerSignIn": "finished", "callback": fields?["callback"] as? String ?? ""])
                return Self.json(["done": true])
            case "/computer-sign-in/cancel":
                log(["computerSignIn": "cancelled"])
                return Self.json(["done": true])
            case "/google-accounts":
                return Self.contents(of: held.fixtures.appending(path: "wire/life/google-accounts.json")).map {
                    Reply(chunks: [$0])
                } ?? Reply(status: 404)
            case "/google-accounts/remove":
                log(["googleAccount": "removed"])
                return Self.json(["done": true])
            case "/notifications-test":
                log(["testNotification": true])
                return Self.json(["sent": true])
            case "/sign-in/matches":
                return Self.json(["matches": []])
            // His card's sign-in form: the password asks a code, the code signs him in and the card settles (the
            // scenario's next step). A password that says so meets a made-up CAPTCHA first, solved by one press on it. Only
            // the field names are logged, never a value.
            case "/sign-in", "/browser-turn", "/sign-in/code", "/sign-in/1password":
                let body = request.httpBody ?? request.httpBodyStream.map(Self.read) ?? Data()
                let fields = Self.object(body) ?? [:]
                log(["signIn": url.path(), "fields": fields.keys.sorted()])
                if fields["password"] as? String == "captcha-first" {
                    return Self.json(["outcome": "captchaNeeded", "why": "the site shows a CAPTCHA"])
                }
                if url.path() == "/browser-turn", fields["ref"] as? String == "dec_00000000c0ec" {
                    return Self.checkout(fields, in: held, log: log)
                }
                if url.path() == "/browser-turn", fields["action"] == nil {
                    let picture = Self.contents(of: held.fixtures.appending(path: "e2e/files/captcha.jpg")) ?? Data()
                    return Self.json([
                        "outcome": "waiting", "why": "the site shows a CAPTCHA",
                        "view": [
                            "generation": "made-up", "width": 360, "height": 520,
                            "picture": picture.base64EncodedString(),
                        ] as [String: Any],
                    ])
                }
                // A public page's: solving it is all its card asks.
                if url.path() == "/browser-turn", fields["ref"] as? String == "dec_00000000ca9c" {
                    Self.advance(from: step, in: held.dir)
                    return Self.json(["outcome": "solved", "why": ""])
                }
                guard url.path() == "/sign-in/code" else {
                    return Self.json(["outcome": "codeNeeded", "why": "The site asked for a code."])
                }
                Self.advance(from: step, in: held.dir)
                return Self.json(["outcome": "signedIn", "why": "Signed in."])
            // His card's Run once: the made-up password is refused when it says so, else the command starts and the card
            // moves to the scenario's next step. Only the field names are logged, never a value.
            case "/admin/run":
                let body = request.httpBody ?? request.httpBodyStream.map(Self.read) ?? Data()
                let fields = Self.object(body) ?? [:]
                log(["adminRun": true, "fields": fields.keys.sorted()])
                if fields["password"] as? String == "wrong-password" { return Self.json(["outcome": "refused"]) }
                Self.advance(from: step, in: held.dir)
                return Self.json(["outcome": "accepted"])
            // His card's Unlock: a made-up helper that takes whatever is sealed to it. Nothing sent is logged.
            case "/unlock/start":
                log(["unlock": "started"])
                let key = Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation
                return Self.json(["status": "ready", "key": key.base64EncodedString()])
            case "/unlock/finish":
                log(["unlock": "finished"])
                return Self.json(["outcome": "unlocked", "cleared": true])
            case "/files":
                log(["blocked_upload": url.path(), "method": request.httpMethod ?? ""])
                return Self.json(["error": "uploads are blocked in inert E2E mode"], status: E2EReplay.forbiddenStatus)
            case let path where path.hasPrefix("/files/dec_"):
                // A card's file: one made-up PDF for any of them.
                log(["file": path])
                let pdf = Self.contents(of: held.fixtures.appending(path: "e2e/files/sample.pdf"))
                return pdf.map { Reply(headers: ["content-type": "application/pdf"], chunks: [$0]) }
                    ?? Self.json([:], status: 404)
            case let path where path.hasPrefix("/chat-files/") || path.hasPrefix("/files/file_"):
                // A chat's file, in any form, or a kept one: one made-up picture for all of them.
                log(["chatFile": path])
                let picture = Self.contents(
                    of: held.fixtures.appending(path: "design/pictures/04f62921efb80bf5e97b0bb91b04e881.jpg"))
                return picture.map { Reply(headers: ["content-type": "image/jpeg"], chunks: [$0]) }
                    ?? Self.json([:], status: 404)
            default: return Self.json([:], status: 404)
            }
        }

        /// A made-up shop's page over his whole screen: each kind of thing he does shows one thing a page can do next. Only
        /// the kind is logged, never what he typed.
        private static func checkout(
            _ fields: [String: Any], in held: Held, log: ([String: Any]) -> Void
        ) -> Reply {
            let room = fields["viewport"] as? [String: Any] ?? [:]
            let action = fields["action"] as? [String: Any]
            let file = held.dir.appending(path: "checkout")
            if let kind = action?["kind"] as? String {
                log(["checkout": kind])
                try? Data(kind.utf8).write(to: file)
            }
            let did = contents(of: file).flatMap { String(bytes: $0, encoding: .utf8) }
            if did == "drag" { return json(["outcome": "timedOut", "why": "Checkout timed out."]) }
            let isBank = did == "text"
            let picture = contents(
                of: held.fixtures.appending(path: "e2e/files/checkout_\(isBank ? "bank" : "shop").jpg"))
            var view: [String: Any] = [
                "generation": isBank ? "bank" : "shop", "width": room["width"] ?? 402, "height": room["height"] ?? 700,
                "picture": (picture ?? Data()).base64EncodedString(), "isSecure": true, "canFillCard": !isBank,
                "isPopup": isBank, "canGoBack": did == "closeTab",
                "host": isBank ? "secure.bank.example" : "shop.example",
                "url": isBank ? "https://secure.bank.example/confirm" : "https://shop.example/checkout",
            ]
            let low = ["x": 20, "y": 560, "width": 360, "height": 46]
            switch did {
            case "press": view["focusedField"] = ["inputType": "number", "rect": low] as [String: Any]
            case "key":
                let countries = ["Austria", "Belgium", "France", "Germany", "Italy", "Japan", "Spain"]
                view["select"] =
                    [
                        "label": "Country", "rect": low,
                        "options": countries.enumerated().map { index, name in
                            ["index": index, "label": name, "isSelected": name == "France", "isDisabled": false]
                                as [String: Any]
                        },
                    ] as [String: Any]
            case "back": view["dialog"] = ["type": "confirm", "message": "Leave without paying?"]
            default: break
            }
            return json(["outcome": "waiting", "why": "", "view": view])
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

        /// The fake voice server: a cited turn's clip and a recorded conversation, as the server's wire test answered them;
        /// anything else it doesn't hold.
        private static func voiceReply(to url: URL, held: Held, log: ([String: Any]) -> Void) -> Reply {
            log(["voice": url.path()])
            switch url.path() {
            case "/status/live":
                guard let pose = held.scenario.voice?.pendant, pose != "unknown" else {
                    return json(["pendant": NSNull()])
                }
                let age: TimeInterval = pose == "stale" ? 7 * 3600 : (pose == "low" ? 60 : 78 * 60)
                let at = Date.now.addingTimeInterval(-age).formatted(.iso8601)
                let pendant: [String: Any] = [
                    "connection": "ready", "recording": pose == "idle" ? "not_recording" : "recording",
                    "batteryPercent": pose == "low" ? 12 : 76, "charging": pose == "low" ? "unverified" : "charging",
                    "knownAt": at, "recordingKnownAt": at,
                ]
                return json(["pendant": pendant])
            case "/owner-voice":
                let state = held.scenario.voice?.ownerVoice ?? "needed"
                return json(["state": state, "exemplars": state == "ready" ? 4 : 0])
            case "/owner-voice/wake-seeds":
                return json(["state": "needed", "count": 0, "target": 3])
            case "/notifications/push-token": return json([:])
            default: break
            }
            let file: String? =
                switch url.path() {
                case "/turns/latest" where held.scenario.voice?.pendant != nil: "e2e/desktop-turns.json"
                case "/turns/clip": held.scenario.voice?.clip ?? "wire/turn-clip.json"
                case let path where path.hasPrefix("/conversations/"): "wire/conversation.json"
                default: nil
                }
            guard let file, let data = contents(of: held.fixtures.appending(path: file)) else {
                return json(["error": "not_found", "message": "not on the fake voice server"], status: notFound)
            }
            return Reply(chunks: [data])
        }

        /// A fixture under `fixtures/` (`wire/life/`: a server test's; `e2e/`: hand-made). One naming a `base` holds only
        /// what differs from that read: its keys replace the base's, its `items` replace the base's of the same id (the
        /// others follow), and its `without` ids leave the base's items out.
        private func fixture(_ path: String, in held: Held) -> String {
            func text(_ path: String) -> String? {
                Self.contents(of: held.fixtures.appending(path: path)).map { String(decoding: $0, as: UTF8.self) }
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
            return Self.text(whole)
        }

        /// A Settings’ Messaging networks or info sheet write (`change_setting` of `messaging.<signal>`, a notify pick's
        /// `change_local_chat_state`, a chat's, a person's or a network's): the step's refusal, else kept, answered in its
        /// recorded fixture's shape with what Life now keeps. Nil: another call.
        private func settingWrite(
            _ tool: String, _ arguments: [String: Any], held: Held, steps: [E2EScenario.Step]
        ) -> (text: String, isError: Bool)? {
            if tool == "change_local_chat_state", let kept = E2EChatFilters.write(arguments) {
                if let refusal = steps.reversed().compactMap({ $0.refuses?[tool] }).first { return (refusal, true) }
                return (Self.text(kept), false)
            }
            if tool == "change_setting", let pluginChanges = Self.pluginEnabledChanges(arguments) {
                if let refusal = steps.reversed().compactMap({ $0.refuses?[tool] }).first { return (refusal, true) }
                Self.state.withLock { now in
                    for (id, value) in pluginChanges { now?.pluginEnabled[id] = value }
                }
                return (Self.text(["ok": true]), false)
            }
            let messaging = tool == "change_setting" ? Self.signalChanges(arguments) : nil
            let mark = ["notify", "sound"].first { arguments.keys.contains($0) }
            let scopes = tool == "change_local_chat_state" && mark != nil ? Self.scopes(arguments) : nil
            let source = arguments["source"] as? String
            guard messaging != nil || scopes != nil else { return nil }
            if let refusal = steps.reversed().compactMap({ $0.refuses?[tool] }).first { return (refusal, true) }
            let level = arguments["notify"] as? String
            let signals = Self.state.withLock { now -> [String: [String: Bool]] in
                for (signal, sources) in messaging ?? [:] { now?.signals[signal, default: [:]].merge(sources) { $1 } }
                if let source, mark == "notify" { now?.notify[source] = .some(level) }
                return now?.signals ?? [:]
            }
            let answer: Any
            if let messaging {
                answer = messaging.keys.map {
                    ["default": [String: Bool](), "key": "messaging.\($0)", "value": signals[$0] ?? [:]]
                }
            } else {
                var marks = Self.object(fixture("wire/life/change_local_chat_state_source.json", in: held)) ?? [:]
                marks["marks"] = (scopes ?? []).map {
                    ["scope": $0, mark ?? "notify": mark.flatMap { arguments[$0] } ?? NSNull()]
                }
                answer = marks
            }
            return (Self.text(answer), false)
        }

        /// A `change_local_chat_state`' scopes as its answer names them: its network, its person, or each of its chats.
        private static func scopes(_ arguments: [String: Any]) -> [String] {
            if let scope = (arguments["source"] ?? arguments["person"]) as? String { return [scope] }
            return (arguments["chats"] as? [[String: Any]] ?? []).compactMap { $0["chat"] as? String }
        }

        /// A `change_setting`'s `plugin.<id>._enabled` changes; nil when it names none.
        private static func pluginEnabledChanges(_ arguments: [String: Any]) -> [String: Bool]? {
            let changes = (arguments["changes"] as? [[String: Any]] ?? []).compactMap {
                change -> (String, Bool)? in
                guard let key = change["key"] as? String,
                    key.hasPrefix("plugin."), key.hasSuffix("._enabled"),
                    let value = change["value"] as? Bool
                else { return nil }
                let id = String(key.dropFirst("plugin.".count).dropLast("._enabled".count))
                return id.isEmpty ? nil : (id, value)
            }
            return changes.isEmpty ? nil : Dictionary(changes) { $1 }
        }

        /// Overlays `pluginEnabled` writes onto `read_settings` (`plugins` and `settings`).
        private static func keptPlugins(in read: String) -> String {
            let overrides = state.withLock { $0?.pluginEnabled ?? [:] }
            guard !overrides.isEmpty, var view = object(read) else { return read }
            if var plugins = view["plugins"] as? [[String: Any]] {
                for i in plugins.indices {
                    guard let id = plugins[i]["id"] as? String, let isOn = overrides[id] else { continue }
                    plugins[i]["isEnabled"] = isOn
                    if isOn { plugins[i].removeValue(forKey: "needsApproval") }
                }
                view["plugins"] = plugins
            }
            if var settings = view["settings"] as? [[String: Any]] {
                for i in settings.indices {
                    guard let key = settings[i]["key"] as? String,
                        key.hasPrefix("plugin."), key.hasSuffix("._enabled")
                    else { continue }
                    let id = String(key.dropFirst("plugin.".count).dropLast("._enabled".count))
                    guard let isOn = overrides[id] else { continue }
                    settings[i]["value"] = isOn
                    settings[i]["now"] = isOn ? "On" : "Off"
                    settings[i]["isChanged"] = isOn
                }
                view["settings"] = settings
            }
            return text(view)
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

        /// A chat list read with what Settings’ Messaging networks wrote here over its networks' notify and signals.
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
            return text(list)
        }

        /// A chat list read as his chat filters leave it (`E2EChatFilters`), while the step says what they catch.
        private static func filtered(_ read: String, by arguments: [String: Any], caught: String?) -> String {
            guard let caught, let list = object(read) else { return read }
            let chats = object(caught)?["chats"] as? [[String: Any]] ?? []
            return text(E2EChatFilters.applied(to: list, caught: chats, filter: arguments["filter"] as? String))
        }

        private static func order(ofAsk key: String) -> Int {
            state.withLock { held in
                if let at = held?.askKeys.firstIndex(of: key) { return at }
                held?.askKeys.append(key)
                return (held?.askKeys.count ?? 1) - 1
            }
        }

        private static func object(_ text: String) -> [String: Any]? {
            object(Data(text.utf8))
        }
        private static func object(_ data: Data) -> [String: Any]? {
            do { return try JSONSerialization.jsonObject(with: data) as? [String: Any] } catch { return nil }
        }

        private static func message(_ result: String, isError: Bool = false) -> String {
            let content = [["type": "text", "text": result]]
            let object: [String: Any] = [
                "jsonrpc": "2.0", "id": 1, "result": ["content": content, "isError": isError],
            ]
            return text(object)
        }

        private static func progress(_ token: String, _ line: Any) -> String {
            let object: [String: Any] = [
                "jsonrpc": "2.0", "method": "notifications/progress",
                "params": ["progressToken": token, "progress": 1, "message": text(line)],
            ]
            return text(object)
        }

        private static func stream(_ events: [String], then failure: URLError.Code? = nil, pace: Double? = nil) -> Reply
        {
            Reply(
                headers: ["content-type": "text/event-stream"],
                chunks: events.map { Data("data: \($0)\n\n".utf8) }, failure: failure, pace: pace)
        }

        /// A held `events/poll`: delivers the current step's scripted `chat.changed` fixture once when set, otherwise
        /// no news after a short hold, never an error (a refused poll would read the list again and poll on a loop).
        private func heldPoll(held: Held, step: Int, log: ([String: Any]) -> Void) -> Reply {
            if let scripted: String = E2EReplay.nextPoll(at: step) {
                log(["poll": "chat.changed", "step": step, "scripted": scripted])
                let parsed: [String: Any] = Self.object(fixture(scripted, in: held)) ?? [:]
                return Self.json(["jsonrpc": "2.0", "id": 1, "result": parsed])
            }
            log(["poll": "chat.changed"])
            let read =
                Self.contents(of: held.fixtures.appending(path: "wire/life/events_poll_chat_changed.json"))
                .flatMap { Self.object($0) } ?? [:]
            let quiet = read.merging(["events": [Any](), "hasMore": false]) { $1 }
            var reply = Self.json(["jsonrpc": "2.0", "id": 1, "result": quiet])
            reply.pace = held.scenario.pollPace ?? 2
            return reply
        }

        private func resolveAnswer(ref: String, options: [String], revise: String?) -> E2EReplay.AnswerReply? {
            Self.state.withLock { held in
                guard var now: Held = held else { return nil }
                defer { held = now }
                if let first: String = now.answered[ref] {
                    return E2EReplay.AnswerReply(
                        text: first, isError: false, lines: [], pace: nil, drop: false, outcome: "repeat",
                        advances: true)
                }
                guard
                    let idx: Int = now.scenario.answers.indices.first(where: {
                        !now.used.contains($0) && now.scenario.answers[$0].ref == ref
                            && now.scenario.answers[$0].options == options
                            && now.scenario.answers[$0].revise == revise
                    })
                else { return nil }
                now.used.insert(idx)
                let answer: E2EScenario.Answer = now.scenario.answers[idx]
                let progress: E2EReplay.AnswerProgress = E2EReplay.answerProgress(
                    at: idx, fallback: answer.progress ?? [])
                let text: String =
                    answer.error ?? answer.then.flatMap {
                        Self.contents(of: now.fixtures.appending(path: $0)).map { String(decoding: $0, as: UTF8.self) }
                    } ?? "{}"
                if answer.error == nil, text.contains("\"state\": \"answered\"") { now.answered[ref] = text }
                let outcome: String =
                    answer.error != nil
                    ? "refused"
                    : answer.drop != nil
                        ? "dropped" : answer.then?.contains("not_sent") == true ? "not_sent" : "answered"
                return E2EReplay.AnswerReply(
                    text: text, isError: answer.error != nil, lines: progress.lines, pace: progress.pace,
                    drop: answer.drop == "before_result", outcome: outcome, advances: answer.advance == true)
            }
        }

        /// A made-up read's times as now: `"@-6m"` six minutes ago, `"@+20m"` in twenty (`fixtures/e2e/agent_work.json`).
        private static func relativeTimes(_ text: String) -> String {
            let pattern = /"@([+-])(\d+)m"/
            return text.replacing(pattern) { match in
                let minutes = (Double(match.2) ?? 0) * (match.1 == "-" ? -60 : 60)
                return "\"\(Date().addingTimeInterval(minutes).ISO8601Format())\""
            }
        }

        /// A made-up read's `"@askKey"`: the key of the last ask Life got, an earlier launch's too, so its entry settles it.
        private static func withLastAskKey(_ text: String, in dir: URL) -> String {
            guard text.contains("@askKey"), let log = contents(of: dir.appending(path: "calls.jsonl")),
                let calls = String(bytes: log, encoding: .utf8)
            else { return text }
            let ask = calls.split(separator: "\n").compactMap { object(String($0)) }
                .last { $0["tool"] as? String == "ask_life" }
            return text.replacing("@askKey", with: ask?["key"] as? String ?? "")
        }

        /// The reminder a tap answers, as Life would have it after: `read`'s own, moved on.
        private static func answered(_ tap: [String: Any], in read: [String: Any]) -> [String: Any] {
            let items = read["items"] as? [[String: Any]] ?? []
            let all = items.flatMap { item in
                [item["reminder"] as? [String: Any]].compactMap(\.self)
                    + (item["reminders"] as? [[String: Any]] ?? [])
            }
            guard var reminder = all.last(where: { $0["id"] as? String == tap["id"] as? String }) else { return [:] }
            reminder["revision"] = tap["revision"]
            let answer = tap["answer"] as? String ?? ""
            if answer == "undo" {
                reminder["undo"] = nil
                reminder["revision"] = (tap["revision"] as? Int ?? 1) + 1
                return reminder
            }
            reminder["state"] = ["done": "done", "later": "later", "stop": "stopped"][answer]
            reminder["undo"] = true
            if answer == "stop" {
                reminder["revision"] = (tap["revision"] as? Int ?? 1) + 1
            } else {
                reminder["answeredAt"] = E2E.now().ISO8601Format()
                reminder["again"] = tap["at"]
            }
            return reminder
        }

        /// One `tools/call`.
        private func tool(
            held: Held, step: Int, steps: [E2EScenario.Step], log: ([String: Any]) -> Void
        ) -> Reply {
            let message = body
            let params = message["params"] as? [String: Any] ?? [:]
            if message["method"] as? String == "events/poll" { return heldPoll(held: held, step: step, log: log) }
            let tool = params["name"] as? String ?? ""
            let arguments = params["arguments"] as? [String: Any] ?? [:]
            let meta = params["_meta"] as? [String: Any] ?? [:]
            let token = meta["progressToken"] as? String
            let key = meta["life/answerKey"] as? String
            func ended(_ text: String, isError: Bool = false, lines: [Any] = [], pace: Double? = nil) -> Reply {
                guard let token else {
                    return Reply(chunks: [Data(Self.message(text, isError: isError).utf8)], pace: pace)
                }
                return Self.stream(
                    lines.map { Self.progress(token, $0) } + [Self.message(text, isError: isError)], pace: pace)
            }
            if let write = settingWrite(tool, arguments, held: held, steps: steps) {
                log([
                    "tool": tool, "outcome": write.isError ? "refused" : "kept",
                    "sound": arguments["sound"] as? String ?? "",
                ])
                return ended(write.text, isError: write.isError)
            }
            switch tool {
            case "submit_request_for_owner":
                let scripted: E2EReplay.SubmitReply? = E2EReplay.nextSubmit()
                let typed = arguments["typed"] as? [String: Any]
                let draft = typed?["draft"] as? [String: Any]
                log([
                    "tool": tool, "outcome": scripted?.outcome ?? "blocked",
                    "channel": draft?["channel"] as? String ?? "", "text": draft?["text"] as? String ?? "",
                ])
                guard let scripted else { return ended("Blocked in inert E2E mode.", isError: true) }
                return ended(scripted.text, isError: scripted.isError)
            case "answer_request_for_owner":
                let ref: String = arguments["ref"] as? String ?? ""
                let options: [String] = arguments["options"] as? [String] ?? []
                let revise: String? = arguments["revise"] as? String
                let reply: E2EReplay.AnswerReply? = resolveAnswer(ref: ref, options: options, revise: revise)
                log([
                    "tool": tool, "ref": ref, "options": options, "key": key ?? "",
                    "undo": arguments["undo"] as? Bool ?? false, "rate": arguments["rate"] as? String ?? "",
                    "person": arguments["person"] as? String ?? "", "revise": revise ?? "",
                    "note": arguments["note"] as? String ?? "",
                    "cardVersion": arguments["cardVersion"] as? String ?? "",
                    "outcome": reply?.outcome ?? "unmatched",
                ])
                let isPaced: Bool = reply?.pace != nil && reply?.drop == false
                if reply?.advances == true, !isPaced { Self.advance(from: step, in: held.dir) }
                guard let reply else { return Self.stream([Self.message("No scripted answer.", isError: true)]) }
                if reply.drop, let token {
                    return Self.stream(
                        reply.lines.map { Self.progress(token, $0) }, then: .networkConnectionLost, pace: reply.pace)
                }
                var answer: Reply = ended(reply.text, isError: reply.isError, lines: reply.lines, pace: reply.pace)
                if reply.advances, isPaced {
                    let dir: URL = held.dir
                    answer.beforeLast = { Self.advance(from: step, in: dir) }
                }
                return answer
            case "ask_life":
                if arguments["stop"] as? Bool == true, let handed = arguments["handed"] as? [String: Any] {
                    log(["tool": tool, "handed": handed])
                    return ended(#"{"done":true,"outcome":"Stopped"}"#)
                }
                if let reminder = arguments["reminder"] as? [String: Any] {
                    log(["tool": tool, "reminder": reminder])
                    let path = steps.reversed().compactMap { $0.reads?["read_life_conversation"] }.first
                    let read = path.map { fixture($0, in: held) }.flatMap(Self.object) ?? [:]
                    return ended(Self.text(["done": true, "reminder": Self.answered(reminder, in: read)]))
                }
                guard let words = arguments["words"] as? String else {
                    if arguments["opened"] as? Bool == true, steps.last?.speaksFirst == true {
                        Self.advance(from: step, in: held.dir)
                        return ended(#"{"done":true,"spoke":true}"#)
                    }
                    return ended(#"{"kind":"reply","entry":0,"text":"","refs":[],"acts":[]}"#)
                }
                let about = (arguments["screen"] as? [String: Any])?["title"] as? String
                log(
                    ["tool": tool, "words": words, "key": key ?? ""].merging(about.map { ["about": $0] } ?? [:]) { $1 })
                if held.scenario.isInterrupted == true, arguments["continues"] == nil {
                    return ended(
                        #"{"kind":"error","entry":903,"what":"Life restarted before it finished this.","code":"interrupted"}"#,
                        lines: [["kind": "thinking", "entry": 903]])
                }
                // Numbers no conversation fixture uses: one it lists as deleted would take his question off the screen.
                if words == held.scenario.steerWords {
                    let own: [String: Any] = [
                        "kind": "reply", "entry": 903, "text": held.scenario.steerAnswer ?? "", "refs": [String](),
                        "acts": [String](),
                    ]
                    return ended(
                        Self.text(own), lines: [["kind": "thinking", "entry": 903]],
                        pace: held.scenario.pace)
                }
                let blocks =
                    held.scenario.items.isEmpty
                    ? ""
                    : "\n\n```life:items\n" + Self.text(held.scenario.items) + "\n```"
                let lead = held.scenario.text ?? Self.lead(counting: held.scenario.items.count)
                let nth = held.scenario.replies == nil ? 0 : Self.order(ofAsk: key ?? words)
                let later = held.scenario.replies.flatMap { nth == 0 ? nil : $0.dropFirst(nth - 1).first ?? $0.last }
                let text = later ?? lead + blocks
                let reply: [String: Any] = [
                    "kind": "reply", "entry": 901 + nth, "text": text, "refs": held.scenario.items, "acts": [],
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
                var lines: [[String: Any]] = [["kind": "step", "verb": "Reading", "what": "your asks"]]
                if held.scenario.steerWords != nil {
                    lines = [
                        ["kind": "thinking", "entry": 901],
                        ["kind": "step", "verb": "Checking", "what": "your schedule"],
                    ]
                }
                lines += spoken
                lines += Array(
                    repeating: ["kind": "step", "verb": "Checking", "what": "your calendar"],
                    count: held.scenario.stepsAfterWords ?? 0)
                return ended(
                    Self.text(reply), lines: lines, pace: held.scenario.pace)
            default:
                let path: String? =
                    (arguments["before"] as? String).flatMap { b in
                        steps.reversed().compactMap { $0.reads?["\(tool).\(b)"] }.first
                    } ?? E2EReplay.keyedFixture(tool: tool, arguments: arguments, upTo: step)
                    ?? steps.reversed().compactMap { $0.reads?[tool] }.first
                if path == nil, E2EReplay.isBlockedWrite(tool) {
                    log(["tool": tool, "outcome": "blocked"])
                    return ended("Blocked in inert E2E mode.", isError: true)
                }
                var read = path.map { fixture($0, in: held) } ?? "{}"
                if tool == "read_settings", held.scenario.voice?.pendant != nil, var view = Self.object(read) {
                    // The full connector read includes setup steps. The wire sample alone lacks them.
                    view["setupSteps"] = [
                        [
                            "id": "pendant", "label": "Pendant", "gain": "Record sound", "state": "done",
                            "isSkippable": true,
                        ]
                    ]
                    read = Self.text(view)
                }
                if tool == "read_settings" { read = Self.keptPlugins(in: read) }
                if tool == "read_agent_work" { read = Self.relativeTimes(read) }
                if tool == "read_life_conversation" { read = Self.withLastAskKey(read, in: held.dir) }
                if tool == "read_messaging_chat_page" { read = E2EReplay.newest(arguments["limit"] as? Int, of: read) }
                let caught = steps.reversed().compactMap { $0.reads?["read_chat_list.filter"] }.first
                let text =
                    tool == "read_chat_list"
                    ? Self.kept(in: Self.filtered(read, by: arguments, caught: caught.map { fixture($0, in: held) }))
                    : read
                if tool == "apply_owner_instruction" {
                    log([
                        "tool": tool, "replaces": arguments["replaces"] as? String ?? "",
                        "text": arguments["text"] as? String ?? "",
                    ])
                } else {
                    log([
                        "tool": tool, "bytes": text.utf8.count, "query": arguments["query"] as? String ?? "",
                        "tier": arguments["tier"] as? String ?? "",
                    ])
                }
                let tier: String = (arguments["tier"] as? String).map { "\(tool):\($0)" } ?? tool
                return ended(text, pace: held.scenario.slow?[tier] ?? held.scenario.slow?[tool])
            }
        }
    }
#endif
