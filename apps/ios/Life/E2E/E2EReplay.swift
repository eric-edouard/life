#if DEBUG
    import Foundation
    import Synchronization

    /// Fail-closed guard and inert local replay state for `FakeLife` (`E2ELife.swift`).
    /// Decodes optional replay fields (`submits`, per-step `chatPages`, `matters`, `poll`, and paced answer progress)
    /// from the same scenario JSON without altering `E2EScenario`, and blocks unscripted write tools and uploads.
    nonisolated internal enum E2EReplay {
        internal struct SubmitReply {
            internal let text: String
            internal let isError: Bool
            internal let outcome: String
        }

        internal struct AnswerProgress {
            internal let lines: [Any]
            internal let pace: Double?
        }

        internal struct AnswerReply {
            internal let text: String
            internal let isError: Bool
            internal let lines: [Any]
            internal let pace: Double?
            internal let drop: Bool
            internal let outcome: String
            internal let advances: Bool
        }

        internal struct StepExtra: Sendable {
            internal let chatPages: [String: String]
            internal let matters: [String: String]
            /// Search's reads, by tier.
            internal let searches: [String: String]
            internal let poll: String?
        }

        internal struct SubmitEntry: Sendable {
            internal let ref: String
            internal let cardVersion: String
            internal let error: String?
        }

        internal struct AnswerExtra: Sendable {
            internal let progressDetails: [Data]
            internal let pace: Double?
        }

        internal struct Store: Sendable {
            internal let steps: [StepExtra]
            internal let submits: [SubmitEntry]
            internal let answers: [AnswerExtra]
            internal var usedSubmits: Set<Int> = []
            internal var deliveredPolls: Set<Int> = []
        }

        internal static let forbiddenStatus: Int = 403
        private static let answerLimitSeconds: Int = 45

        /// Every write or side-effect MCP tool that must fail closed unless explicitly scripted by the scenario.
        private static let writeTools: Set<String> = [
            "act_in_chat", "adapt_message_to_chat_language", "answer_request_for_owner", "apply_owner_instruction",
            "change_design", "change_directory_entry", "change_local_chat_state", "change_registered_agent",
            "change_setting", "change_todo_item", "correct_memory", "delete_from_memory", "manage_connected_life",
            "open_mac_setup_step", "remove_or_restore_life_appointment", "revoke_paired_app",
            "save_owner_words_to_memory",
            "submit_request_for_owner",
        ]

        private static let store: Mutex<Store?> = Mutex(nil)

        /// Clears any previously loaded replay state before installing a new E2E session.
        internal static func reset() { store.withLock { $0 = nil } }

        /// Loads optional replay fields from the raw scenario JSON data alongside `E2E.install()`.
        internal static func load(from data: Data) {
            let decoded: Any
            do {
                decoded = try JSONSerialization.jsonObject(with: data)
            } catch {
                store.withLock { $0 = nil }
                return
            }
            guard let root: [String: Any] = decoded as? [String: Any] else {
                store.withLock { $0 = nil }
                return
            }
            let rawSteps: [[String: Any]] = root["steps"] as? [[String: Any]] ?? []
            let steps: [StepExtra] = rawSteps.map { entry in
                StepExtra(
                    chatPages: entry["chatPages"] as? [String: String] ?? [:],
                    matters: entry["matters"] as? [String: String] ?? [:],
                    searches: entry["searches"] as? [String: String] ?? [:],
                    poll: entry["poll"] as? String)
            }
            let rawSubmits: [[String: Any]] = root["submits"] as? [[String: Any]] ?? []
            let submits: [SubmitEntry] = rawSubmits.compactMap { entry in
                guard let ref: String = entry["ref"] as? String else { return nil }
                return SubmitEntry(
                    ref: ref, cardVersion: entry["cardVersion"] as? String ?? "v1", error: entry["error"] as? String)
            }
            let rawAnswers: [[String: Any]] = root["answers"] as? [[String: Any]] ?? []
            let answers: [AnswerExtra] = rawAnswers.map { entry in
                let details: [[String: Any]] = entry["progressDetails"] as? [[String: Any]] ?? []
                let encoded: [Data] = details.compactMap { item in
                    do {
                        return try JSONSerialization.data(withJSONObject: item)
                    } catch {
                        return nil
                    }
                }
                return AnswerExtra(progressDetails: encoded, pace: entry["pace"] as? Double)
            }
            store.withLock { $0 = Store(steps: steps, submits: submits, answers: answers) }
        }

        /// A chat page's newest `limit` messages, as Life answers a page read ahead: the whole page comes at the open.
        internal static func newest(_ limit: Int?, of page: String) -> String {
            do {
                guard let limit,
                    var read = try JSONSerialization.jsonObject(with: Data(page.utf8)) as? [String: Any],
                    let messages = read["messages"] as? [Any], messages.count > limit
                else { return page }
                read["messages"] = Array(messages.prefix(limit))
                read["earlier"] = "older"
                read["isStart"] = false
                return String(bytes: try JSONSerialization.data(withJSONObject: read), encoding: .utf8) ?? page
            } catch {
                return page
            }
        }

        internal static func isBlockedWrite(_ tool: String) -> Bool { writeTools.contains(tool) }

        /// Returns a scripted `events/poll` (`chat.changed`) fixture path once when `step` is reached.
        internal static func nextPoll(at step: Int) -> String? {
            store.withLock { current in
                guard var held: Store = current, step >= 0, step < held.steps.count,
                    let pollPath: String = held.steps[step].poll,
                    !held.deliveredPolls.contains(step)
                else { return nil }
                held.deliveredPolls.insert(step)
                current = held
                return pollPath
            }
        }

        /// Resolves per-chat (`read_messaging_chat_page`), per-matter (`read_matter`) or per-tier (`search_phone`) fixture overrides up to `step`.
        internal static func keyedFixture(tool: String, arguments: [String: Any], upTo step: Int) -> String? {
            store.withLock { current in
                guard let held: Store = current else { return nil }
                let limit: Int = min(step + 1, held.steps.count)
                guard limit > 0 else { return nil }
                let active: ArraySlice<StepExtra> = held.steps.prefix(limit)
                switch tool {
                case "read_messaging_chat_page":
                    guard let target: String = (arguments["chat"] as? String) ?? (arguments["person"] as? String)
                    else { return nil }
                    return active.reversed().compactMap { $0.chatPages[target] }.first
                case "read_matter":
                    guard let matterID: String = arguments["id"] as? String else { return nil }
                    return active.reversed().compactMap { $0.matters[matterID] }.first
                case "search_phone":
                    guard let tier: String = arguments["tier"] as? String else { return nil }
                    return active.reversed().compactMap { $0.searches[tier] }.first
                default:
                    return nil
                }
            }
        }

        /// Returns optional structured SSE progress lines and pacing for the answer at `index`.
        internal static func answerProgress(at index: Int, fallback: [String]) -> AnswerProgress {
            let extra: AnswerExtra? = store.withLock { current in
                guard let held: Store = current, index >= 0, index < held.answers.count else { return nil }
                return held.answers[index]
            }
            if let extra, !extra.progressDetails.isEmpty {
                let decoded: [[String: Any]] = extra.progressDetails.compactMap { item in
                    do {
                        return try JSONSerialization.jsonObject(with: item) as? [String: Any]
                    } catch {
                        return nil
                    }
                }
                let plan: [String] = Array(Set(decoded.compactMap { $0["step"] as? String })).sorted()
                let lines: [Any] = [["plan": plan, "limitSeconds": answerLimitSeconds]] + decoded
                return AnswerProgress(lines: lines, pace: extra.pace)
            }
            let lines: [Any] =
                fallback.isEmpty
                ? [] : [["plan": fallback, "limitSeconds": answerLimitSeconds]] + fallback.map { ["step": $0] }
            return AnswerProgress(lines: lines, pace: extra?.pace)
        }

        /// Returns the next scripted inert `submit_request_for_owner` response, or nil to fail closed.
        internal static func nextSubmit() -> SubmitReply? {
            store.withLock { current in
                guard var held: Store = current,
                    let idx: Int = held.submits.indices.first(where: { !held.usedSubmits.contains($0) })
                else { return nil }
                held.usedSubmits.insert(idx)
                current = held
                let next: SubmitEntry = held.submits[idx]
                if let error: String = next.error {
                    return SubmitReply(text: error, isError: true, outcome: "refused")
                }
                let payload: [String: Any] = ["ref": next.ref, "cardVersion": next.cardVersion]
                let data: Data
                do {
                    data = try JSONSerialization.data(withJSONObject: payload)
                } catch {
                    data = Data()
                }
                let text: String = String(bytes: data, encoding: .utf8) ?? "{}"
                return SubmitReply(text: text, isError: false, outcome: "submitted")
            }
        }
    }
#endif
