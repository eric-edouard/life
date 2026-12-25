import Foundation
import LifeWire

/// What is left on one AI account Life runs on: one bar in Settings' pictures. A share Life doesn't know is nil, never
/// a full or an empty account.
public struct AccountShare: Sendable, Equatable, Identifiable {
    public enum Job: Sendable, Equatable { case memory, askLife, agents }

    /// The memory's row: its own login, never one of T3's accounts.
    public static let memoryID = "memory"

    public let id: String
    public let name: String
    public let jobs: [Job]
    /// From 0 to 1.
    public let left: Double?
    /// Dollars left, for an account paid by credit.
    public let credit: ModelSpending.Amount?
    public let resetsAt: Date?
    /// The plan window `left` and `resetsAt` are of; nil for the memory's own reading, whose length Life isn't told.
    public let window: AccountPlanUsage.Window?
    /// T3 may not read this account's plan until he allows it.
    public let needsAccess: Bool

    public var isUsedUp: Bool { left.map { $0 < 0.01 } ?? false }

    public func pace(now: Date) -> UsagePace? { window?.pace(now: now) }

    /// The memory's own account first, then Ask Life's and the agents', one row when they share it. `choices` are
    /// Agent AI's, which tell a model's id from its name.
    public static func of(
        _ overview: AIAccountsOverview, spending: ModelSpending?, choices: [Setting.Choice] = []
    ) -> [AccountShare] {
        let memory = overview.memory
        let isMemoryOpenRouter = memory.provider == "OpenRouter" || memory.engine == "openrouter"
        let router = isMemoryOpenRouter ? spending?.openRouter : nil
        let spentThisMonth =
            router?.totalMonthly?.amount ?? router?.memoryAndVoice.meteredUsageCost.amount ?? 0
        // A credit's bar is what is left of what is left and spent this month together.
        let credit = router?.creditLeft.flatMap { left -> Double? in
            guard left.amount > 0 else { return 0 }
            return left.amount / (left.amount + spentThisMonth)
        }
        let openRouterIds: Set<String> = Set(
            (overview.accounts ?? [])
                .filter { $0.instanceId == "pi" || $0.driver == "pi" }
                .map(\.instanceId)
                + ["pi"]
        )
        let mergedAgentJobs: [Job] =
            isMemoryOpenRouter
            ? users(of: overview).filter { $0.account.map(openRouterIds.contains) == true }.map(\.job)
            : []
        var shares = [
            AccountShare(
                id: memoryID, name: memory.provider, jobs: [.memory] + mergedAgentJobs,
                left: memory.usage.map { room(usedPercent: $0.usedPercent) } ?? credit, credit: router?.creditLeft,
                resetsAt: memory.usage?.resetsAt, window: nil, needsAccess: false)
        ]
        for user in users(of: overview) {
            guard let id = user.account, !shares.contains(where: { $0.id == id }) else { continue }
            if isMemoryOpenRouter, openRouterIds.contains(id) { continue }
            shares.append(of(id, in: overview, spending: spending, choices: choices, named: user.effective))
        }
        return shares
    }

    /// Every account Life can tell of: the ones it runs on, then the signed-in ones it doesn't.
    public static func all(
        _ overview: AIAccountsOverview, spending: ModelSpending?, choices: [Setting.Choice] = []
    ) -> [AccountShare] {
        let used = of(overview, spending: spending, choices: choices)
        let mergedOpenRouter = used.first { $0.id == memoryID }?.jobs.count ?? 0 > 1
        let rest = (overview.accounts ?? []).filter { account in
            if used.contains(where: { $0.id == account.instanceId }) { return false }
            if mergedOpenRouter, account.instanceId == "pi" || account.driver == "pi" { return false }
            return true
        }
        return used
            + rest.map { of($0.instanceId, in: overview, spending: spending, choices: choices, named: $0.label) }
    }

    private static func of(
        _ id: String, in overview: AIAccountsOverview, spending: ModelSpending?, choices: [Setting.Choice],
        named: String
    ) -> AccountShare {
        let account = overview.accounts?.first { $0.instanceId == id }
        let isOpenRouter = id == "pi" || account?.driver == "pi"
        let router = isOpenRouter ? spending?.openRouter : nil
        let routerSpent =
            router?.totalMonthly?.amount
            ?? ((router?.memoryAndVoice.meteredUsageCost.amount ?? 0)
                + (router?.agents.meteredUsageCost?.amount ?? 0))
        let routerCreditLeft = router?.creditLeft.flatMap { left -> Double? in
            guard left.amount > 0 else { return 0 }
            return left.amount / (left.amount + routerSpent)
        }
        let models = ModelsInUse(on: id, in: overview, choices: choices)
        let window = account?.windows
            .filter { $0.usedPercent != nil && models.isCounted(by: $0) == true }
            .max { ($0.usedPercent ?? 0) < ($1.usedPercent ?? 0) }
        return AccountShare(
            id: id, name: account?.label ?? named.components(separatedBy: " · ")[0],
            jobs: users(of: overview).filter { $0.account == id }.map(\.job),
            left: isOpenRouter ? routerCreditLeft : window?.usedPercent.map(room),
            credit: router?.creditLeft, resetsAt: window?.resetsAt, window: window,
            needsAccess: account?.needsUsageAccess == true)
    }

    fileprivate static func users(of overview: AIAccountsOverview)
        -> [(job: Job, account: String?, effective: String)]
    {
        [
            (.askLife, overview.askLife.instanceId, overview.askLife.effective),
            (.agents, overview.agents.instanceId, overview.agents.effective),
        ]
    }

    static func room(usedPercent: Double) -> Double { min(1, max(0, 1 - usedPercent / 100)) }

    /// The one line under the bars: what is wrong first.
    public static func line(_ shares: [AccountShare]) -> String? {
        if shares.isEmpty { return nil }
        if let out = shares.first(where: \.isUsedUp) { return "\(out.name) is used up" }
        if shares.allSatisfy({ $0.left == nil }) { return nil }
        if shares.contains(where: { $0.left == nil }) { return "Partly unknown" }
        return shares.contains { ($0.left ?? 1) < 0.15 } ? "Almost used up" : "Plenty left"
    }
}

/// The models one account's users run on, to tell the usage windows that count them.
public struct ModelsInUse: Sendable {
    private let effective: [String]
    private let ids: Set<String>

    public init(on id: String, in overview: AIAccountsOverview, choices: [Setting.Choice]) {
        let users = AccountShare.users(of: overview).filter { $0.account == id }.map(\.effective)
        effective = users
        ids = Set(
            choices.compactMap(\.agent).filter { option in
                option.instanceId == id && users.contains("\(option.account) · \(option.modelName)")
            }.map(\.modelId))
    }

    /// Whether `window` counts a model in use; nil when Life can't tell which model that is.
    public func isCounted(by window: AccountPlanUsage.Window) -> Bool? {
        guard let models = window.modelIds, !models.isEmpty else { return true }
        if models.contains(where: { model in
            ids.contains { $0.contains(model) || model.contains($0) } || effective.contains { $0.contains(model) }
        }) {
            return true
        }
        return ids.isEmpty ? nil : false
    }
}
