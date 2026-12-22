import Foundation
import LifeWire

/// What is left on one AI account Life runs on: one bar in Settings' pictures. A share Life doesn't know is nil, never
/// a full or an empty account.
public struct AccountShare: Sendable, Equatable, Identifiable {
    public enum Job: Sendable, Equatable { case memory, askLife, agents }

    public let id: String
    public let name: String
    public let jobs: [Job]
    /// From 0 to 1.
    public let left: Double?
    /// Dollars left, for an account paid by credit.
    public let credit: ModelSpending.Amount?
    public let resetsAt: Date?

    public var isUsedUp: Bool { left.map { $0 < 0.01 } ?? false }

    /// The memory's own account first, then Ask Life's and the agents', one row when they share it.
    public static func of(_ overview: AIAccountsOverview, spending: ModelSpending?) -> [AccountShare] {
        let memory = overview.memory
        let router = memory.provider == "OpenRouter" ? spending?.openRouter : nil
        // A credit's bar is what is left of what is left and spent this month together.
        let credit = router?.creditLeft.flatMap { left -> Double? in
            guard left.amount > 0 else { return 0 }
            return left.amount / (left.amount + (router?.memoryAndVoice.meteredUsageCost.amount ?? 0))
        }
        var shares = [
            AccountShare(
                id: "memory", name: memory.provider, jobs: [.memory],
                left: memory.usage.map { room(usedPercent: $0.usedPercent) } ?? credit, credit: router?.creditLeft,
                resetsAt: memory.usage?.resetsAt)
        ]
        let users: [(job: Job, account: String?, effective: String)] = [
            (.askLife, overview.askLife.instanceId, overview.askLife.effective),
            (.agents, overview.agents.instanceId, overview.agents.effective),
        ]
        for user in users {
            guard let id = user.account, !shares.contains(where: { $0.id == id }) else { continue }
            let on = users.filter { $0.account == id }
            let account = overview.accounts?.first { $0.instanceId == id }
            let window = account?.tightest(for: on.map { $0.effective })
            shares.append(
                AccountShare(
                    id: id, name: account?.label ?? user.effective.components(separatedBy: " · ")[0],
                    jobs: on.map { $0.job }, left: window?.usedPercent.map(room), credit: nil,
                    resetsAt: window?.resetsAt))
        }
        return shares
    }

    private static func room(usedPercent: Double) -> Double { min(1, max(0, 1 - usedPercent / 100)) }

    /// The one line under the bars: what is wrong first.
    public static func line(_ shares: [AccountShare]) -> String? {
        if shares.isEmpty { return nil }
        if let out = shares.first(where: \.isUsedUp) { return "\(out.name) is used up" }
        if shares.allSatisfy({ $0.left == nil }) { return nil }
        if shares.contains(where: { $0.left == nil }) { return "Partly unknown" }
        return shares.contains { ($0.left ?? 1) < 0.15 } ? "Almost used up" : "Plenty left"
    }
}

extension AccountPlanUsage {
    /// The window that runs out first. One that counts only some models matters only to who runs on them (`effective`
    /// names the model).
    fileprivate func tightest(for effective: [String]) -> Window? {
        windows.filter { window in
            guard window.usedPercent != nil else { return false }
            guard let models = window.modelIds, !models.isEmpty else { return true }
            return models.contains { model in effective.contains { $0.contains(model) } }
        }
        .max { ($0.usedPercent ?? 0) < ($1.usedPercent ?? 0) }
    }
}
