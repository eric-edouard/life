import Foundation
import LifeAppWire
import Observation

/// Agent accounts: the AI accounts T3 runs his agents on, each turned on or off, signed in, out or updated through T3's
/// own calls (`life agent-service providers`, the ask on stdin so a typed key is never an argument). Life names no
/// provider: each row and each control is what T3 says of it.
@preconcurrency @MainActor @Observable
public final class SetupAgents {
    public internal(set) var accounts: [AgentAccount]?
    public internal(set) var signIn: (instanceId: String, step: AgentSignIn)?
    public internal(set) var why: String?
    public internal(set) var isAsking = false
    /// Step to return to when `AgentsStep` was opened inline from onboarding (e.g. from `AIStep`).
    public var returnTo: SetupStep?
    /// How many changes he asked of T3 on the page: a poll's list read before one is older than its answer.
    var changes = 0

    private let supervisor: Supervisor
    private let host: SetupHost
    @ObservationIgnored var isAIBusy: @MainActor () -> Bool = { false }

    init(supervisor: Supervisor, host: SetupHost) {
        self.supervisor = supervisor
        self.host = host
    }

    /// Marks an external change (e.g. AI provider pick or Codex removal) so in-flight polls don't overwrite fresh state.
    func noteChange() { changes += 1 }

    /// Whether `account` is the primary default Codex instance, whose sign-in is Life's one ChatGPT login.
    public func isPrimaryCodex(_ account: AgentAccount) -> Bool {
        account.instanceId == "codex" && !account.canRemove
    }

    /// The accounts as T3 lists them now; a sign-in he started ends once T3 says that account is signed in. A poll's
    /// list is dropped when he asked T3 for a change while it was read, so an older list never overwrites a newer one.
    public func read(isPoll: Bool = false) async {
        let before = changes
        guard let rows: [AgentAccount] = await providersAsk(ProvidersAsk("list"), isRead: true),
            !isPoll || (before == changes && !isAIBusy())
        else { return }
        // A first list after none could be read (agents were off) clears why; a tap's failure stays.
        if accounts == nil { why = nil }
        accounts = rows
        if let flow = signIn, rows.contains(where: { $0.instanceId == flow.instanceId && $0.signedIn }) {
            signIn = nil
            host.activate()
        }
    }

    /// Reads the accounts every 3 s while the page shows, and a running sign-in's state from T3, so its page or code
    /// shows once T3 has it and a sign-in finished in his browser shows at once.
    public func follow() async {
        while !Task.isCancelled {
            if !isAIBusy() {
                if let flow = signIn {
                    let before = changes
                    let step: AgentSignIn? = await providersAsk(
                        ProvidersAsk("sign-in-state", instanceId: flow.instanceId), isRead: true)
                    // A cancelled attempt must never open its page over a new sign-in on the same account.
                    if let step, before == changes, !Task.isCancelled,
                        signIn?.instanceId == flow.instanceId,
                        step.flowId == nil || flow.step.flowId == nil || step.flowId == flow.step.flowId
                    {
                        show(step, for: flow.instanceId)
                    }
                }
                await read(isPoll: true)
            }
            do { try await host.sleep(.seconds(3)) } catch { return }
        }
    }

    public func turn(_ instanceId: String, on: Bool) async {
        guard signIn == nil else { return }
        await ask(ProvidersAsk(on ? "enable" : "disable", instanceId: instanceId))
    }

    public func signOut(_ instanceId: String) async {
        guard signIn == nil else { return }
        await asking {
            let _: [AgentAccount]? = await providersAsk(ProvidersAsk("sign-out", instanceId: instanceId))
        }
    }

    public func update(_ instanceId: String) async {
        guard signIn == nil else { return }
        await ask(ProvidersAsk("update", instanceId: instanceId))
    }

    public func install(_ instanceId: String) async {
        guard signIn == nil else { return }
        await ask(ProvidersAsk("install", instanceId: instanceId))
    }

    /// Another account of this one's provider: T3 makes it, and it lists as its own row to sign in.
    public func addAccount(from instanceId: String) async {
        guard signIn == nil else { return }
        await ask(ProvidersAsk("add-account", instanceId: instanceId))
    }

    /// An account he added, removed through T3; never a provider's own.
    public func removeAccount(_ instanceId: String) async {
        guard signIn == nil else { return }
        await ask(ProvidersAsk("remove-account", instanceId: instanceId))
    }

    /// Saves a confirmed backup selection to T3 (`fallbackModelSelection` via `server.updateSettings`).
    @discardableResult
    public func setBackup(instanceId: String, model: String) async -> Bool {
        guard signIn == nil else { return false }
        var saved = false
        await asking {
            let rows: [AgentAccount]? = await providersAsk(
                ProvidersAsk("set-backup", instanceId: instanceId, model: model, confirmed: true))
            saved = rows != nil
        }
        return saved
    }

    /// Clears T3's backup selection (`fallbackModelSelection: null`).
    @discardableResult
    public func clearBackup() async -> Bool {
        guard signIn == nil else { return false }
        var cleared = false
        await asking {
            let rows: [AgentAccount]? = await providersAsk(ProvidersAsk("clear-backup"))
            cleared = rows != nil
        }
        return cleared
    }

    /// Sign in: T3 starts its own sign-in, and its page opens in his browser.
    public func signIn(_ instanceId: String) async {
        guard signIn == nil else { return }
        await asking {
            let step: AgentSignIn? = await providersAsk(ProvidersAsk("sign-in", instanceId: instanceId))
            show(step, for: instanceId)
        }
    }

    /// What he pasted from his browser, or the values he typed (a key), handed back to T3's sign-in.
    public func finishSignIn(pasted: String, values: [String: String]) async {
        guard let flow = signIn, let flowId = flow.step.flowId else { return }
        var ask = ProvidersAsk("finish-sign-in", instanceId: flow.instanceId, flowId: flowId)
        if flow.step.fields?.isEmpty == false {
            ask.values = values
            if let interaction = flow.step.interactionId { ask.interactionId = interaction }
        } else {
            guard !pasted.trimmed.isEmpty else { return }
            ask.callback = pasted.trimmed
        }
        await asking {
            // A refused answer (a wrong paste) ends nothing: T3's sign-in still waits for the right one.
            if let step: AgentSignIn = await providersAsk(ask) { show(step, for: flow.instanceId) }
        }
    }

    public func cancelSignIn() async {
        guard let flow = signIn else { return }
        signIn = nil
        guard let flowId = flow.step.flowId else { return }
        await asking {
            let _: AgentSignIn? = await providersAsk(
                ProvidersAsk("cancel-sign-in", instanceId: flow.instanceId, flowId: flowId))
        }
    }

    /// The page T3 named opened again in his browser.
    public func openSignInPage() {
        if let url = signIn?.step.url.flatMap(URL.init(string:)) { host.open(url) }
    }

    /// A sign-in's step from T3: kept while it runs, its page opened when it names a new one.
    private func show(_ step: AgentSignIn?, for instanceId: String) {
        guard let step, !["idle", "succeeded", "cancelled", "failed"].contains(step.phase) else {
            if step?.phase == "failed" { why = step?.message ?? "Sign-in did not finish." }
            signIn = nil
            return
        }
        let isNewPage = step.url != nil && step.url != signIn?.step.url
        signIn = (instanceId, step)
        if isNewPage { openSignInPage() }
    }

    /// One change asked of T3, then the accounts read again.
    private func ask(_ body: ProvidersAsk) async {
        await asking {
            let _: [AgentAccount]? = await providersAsk(body)
        }
    }

    private func asking(_ work: () async -> Void) async {
        guard !isAIBusy() else { return }
        isAsking = true
        changes += 1
        // A tap starts afresh; what went wrong stays until his next one, never cleared by a read.
        why = nil
        await work()
        isAsking = false
        await read()
    }

    /// One ask of `life agent-service providers`: T3's answer, or nil with why in `why`. A failed read (the poll)
    /// says why only while no accounts show, so a passing hiccup never sits under healthy rows.
    private func providersAsk<T: Decodable>(_ body: ProvidersAsk, isRead: Bool = false) async -> T? {
        let input: String
        do { input = try HelperRead.json(body) } catch { return nil }
        let answer = await host.run(["agent-service", "providers"], input: input)
        guard answer.code == 0 else {
            if !isRead || accounts == nil {
                why = answer.err.trimmed.isEmpty ? "Life could not reach your agents." : answer.err.trimmed
            }
            return nil
        }
        switch HelperRead.parse(T.self, code: answer.code, out: answer.out) {
        case .success(let value):
            supervisor.report(nil, for: .agents)
            return value
        case .failure(let failure):
            supervisor.report(failure, for: .agents)
            return nil
        }
    }
}

extension Setup {
    /// "Done" on the agent accounts page: returns to onboarding when opened from `AIStep`, else closes the window.
    public func closeAgents() {
        agentAccounts.signIn = nil
        if let back = agentAccounts.returnTo {
            agentAccounts.returnTo = nil
            jump(to: back)
            Task {
                await supervisor.refresh()
                await agentAccounts.read()
            }
            return
        }
        host.closeWindow()
    }
}

extension AgentAccount {
    /// Exact available default model for backup selection, or the first listed model when none is marked default.
    public var defaultBackupModel: BackupModel? {
        backupModels?.first(where: { $0.isDefault == true }) ?? backupModels?.first
    }

    /// Friendly model name when T3's catalog lists `modelId`, falling back to its exact id.
    public func backupModelLabel(for modelId: String) -> String {
        backupModels?.first(where: { $0.id == modelId })?.name ?? modelId
    }

    /// Human-readable limit line naming the provider, verified window and local reset day/time.
    public func limitSummary(
        now: Date = Date(),
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String? {
        guard let limit else { return nil }
        let window = Self.windowLabel(for: limit)
        guard let resetDate = Self.parseISO8601(limit.resetsAt) else {
            return "\(label) reached its \(window) limit."
        }
        let resetText = Self.formatReset(resetDate, now: now, calendar: calendar, locale: locale)
        return "\(label) reached its \(window) limit. Resets \(resetText)."
    }

    private static func windowLabel(for limit: UsageLimit) -> String {
        if limit.kind == "weekly" { return "weekly" }
        if limit.kind == "monthly" { return "monthly" }
        if let mins = limit.windowDurationMins, mins > 0 {
            if mins.isMultiple(of: 1440) {
                let days = mins / 1440
                return days == 7 ? "weekly" : "\(days)-day"
            }
            if mins.isMultiple(of: 60) {
                return "\(mins / 60)-hour"
            }
            return "\(mins)-minute"
        }
        return limit.kind == "session" ? "session" : "usage"
    }

    static func parseISO8601(_ value: String) -> Date? {
        let withFractional = ISO8601DateFormatter()
        withFractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = withFractional.date(from: value) { return date }
        let plain = ISO8601DateFormatter()
        plain.formatOptions = [.withInternetDateTime]
        return plain.date(from: value)
    }

    private static func formatReset(_ date: Date, now: Date, calendar: Calendar, locale: Locale) -> String {
        let time = date.formatted(
            Date.FormatStyle(
                date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: calendar.timeZone))
        if calendar.isDate(date, inSameDayAs: now) {
            return "today at \(time)"
        }
        let day = date.formatted(
            Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
                .weekday(.abbreviated)
                .month(.abbreviated)
                .day())
        return "\(day) at \(time)"
    }
}
