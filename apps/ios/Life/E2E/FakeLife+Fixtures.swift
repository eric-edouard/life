import Wire
import LifeTransport
import SwiftUI
#if DEBUG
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
    nonisolated extension FakeLife {
        static func read(_ stream: InputStream) -> Data {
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
        static func voiceReply(to url: URL, held: Held, log: ([String: Any]) -> Void) -> Reply {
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
        func fixture(_ path: String, in held: Held) -> String {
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
        static func kept(in read: String) -> String {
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

        static func order(ofAsk key: String) -> Int {
            state.withLock { held in
                if let at = held?.askKeys.firstIndex(of: key) { return at }
                held?.askKeys.append(key)
                return (held?.askKeys.count ?? 1) - 1
            }
        }

        static func object(_ text: String) -> [String: Any]? {
            object(Data(text.utf8))
        }
        static func object(_ data: Data) -> [String: Any]? {
            do { return try JSONSerialization.jsonObject(with: data) as? [String: Any] } catch { return nil }
        }

        static func message(_ result: String, isError: Bool = false) -> String {
            let content = [["type": "text", "text": result]]
            let object: [String: Any] = [
                "jsonrpc": "2.0", "id": 1, "result": ["content": content, "isError": isError],
            ]
            return text(object)
        }

        static func progress(_ token: String, _ line: Any) -> String {
            let object: [String: Any] = [
                "jsonrpc": "2.0", "method": "notifications/progress",
                "params": ["progressToken": token, "progress": 1, "message": text(line)],
            ]
            return text(object)
        }

        static func stream(_ events: [String], then failure: URLError.Code? = nil, pace: Double? = nil) -> Reply {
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
        static func answered(_ tap: [String: Any], in read: [String: Any]) -> [String: Any] {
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
        func tool(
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
