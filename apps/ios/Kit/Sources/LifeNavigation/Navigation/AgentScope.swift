import Foundation
import LifeWire

/// One area or project with an AI choice of its own (`agentService.scopes`): who starts its work, and who may see it.
public struct AgentScope: Sendable, Equatable, Identifiable {
    /// `area:home`, `project:kitchen`.
    public let id: String
    public let name: String
    /// The accounts that may see its work; nil: every one.
    public let allowed: [String]?
    /// What its work starts on, as Agent AI's value; nil: his usual AI.
    public let selection: SettingValue?
    /// The area a project is in, whose own choice holds for it too.
    public let area: Area?

    public struct Area: Sendable, Equatable {
        public let name: String
        public let allowed: [String]?
        public let starts: String?
    }

    public init(
        id: String, name: String, allowed: [String]? = nil, selection: SettingValue? = nil, area: Area? = nil
    ) {
        (self.id, self.name, self.allowed, self.selection, self.area) = (id, name, allowed, selection, area)
    }

    /// The account he picked for it; nil: its area's, else his usual AI.
    public var picked: String? { selection.flatMap(AISelection.init)?.instanceId }
    public var starts: String? { picked ?? area?.starts }

    /// Both its own list and its area's must let `account` in, as the computer holds it (`scopeRecipientsOf`).
    public func mayBeSeen(by account: String) -> Bool {
        allowed?.contains(account) != false && !isLeftOutByArea(account)
    }

    public func isLeftOutByArea(_ account: String) -> Bool { area?.allowed?.contains(account) == false }

    /// The only accounts that may see it; nil: every one.
    public var only: [String]? {
        guard let allowed else { return area?.allowed }
        return allowed.filter { !isLeftOutByArea($0) }
    }

    /// What Remove leaves behind.
    public var afterRemoval: String {
        if let area, area.allowed != nil || area.starts != nil {
            return "It then follows what you chose for \(area.name)."
        }
        let exception = id.hasPrefix("area:") ? "a project in it" : "its area"
        return "It goes back to your usual AI, and every AI may see its work unless \(exception) says otherwise."
    }

    /// "ChatGPT starts, only ChatGPT and Claude", "Usual AI".
    public func words(naming name: (String) -> String) -> String {
        [
            starts.map { "\(name($0)) starts" } ?? "Usual AI",
            only.map { "only \($0.map(name).formatted(.list(type: .and)))" },
        ]
        .compactMap(\.self).joined(separator: ", ")
    }
}

/// The whole of `agentService.scopes`: each change takes what Life holds and gives the whole value back, every other area
/// and project as it is.
public struct AgentScopes: Sendable {
    public static let key = "agentService.scopes"

    private let all: [String: SettingValue]

    /// One with nothing chosen in it is not a choice.
    public init(_ value: SettingValue) {
        if case .record(let all) = value { self.all = all.filter { $0.value != .record([:]) } } else { all = [:] }
    }

    /// Those he set, in the order of `names`, then the ones no name came for.
    public func list(named names: [AgentScopeName]) -> [AgentScope] {
        let known = names.filter { all[$0.id] != nil }.map(\.id)
        return (known + all.keys.filter { !known.contains($0) }.sorted()).map { scope($0, named: names) }
    }

    public func scope(_ id: String, named names: [AgentScopeName]) -> AgentScope {
        let named = names.first { $0.id == id }
        let name = named?.name ?? Self.words(id)
        let area = named?.area.map { id in
            let area = scope(id, named: names.filter { $0.id == id && $0.area == nil })
            return AgentScope.Area(name: area.name, allowed: area.allowed, starts: area.starts)
        }
        guard case .record(let parts)? = all[id] else { return AgentScope(id: id, name: name, area: area) }
        let allowed = parts["allowed"]?.items.compactMap(\.text)
        return AgentScope(id: id, name: name, allowed: allowed, selection: parts["selection"], area: area)
    }

    /// The ones left to add.
    public func rest(of names: [AgentScopeName]) -> [AgentScopeName] { names.filter { all[$0.id] == nil } }

    /// `project:kitchen-renovation` as "Kitchen renovation", when Life sent no name for it.
    static func words(_ id: String) -> String {
        let words = id.split(separator: ":").last.map(String.init)?.replacingOccurrences(of: "-", with: " ") ?? id
        return words.prefix(1).uppercased() + words.dropFirst()
    }

    /// `id` starts on `selection`; null: his usual AI.
    public func starting(_ id: String, on selection: SettingValue) -> SettingValue {
        change(id) { $0["selection"] = selection == .null ? nil : selection }
    }

    /// Whether `account` may see `id`'s work. `accounts` are those he sees listed. The list stays even once all of them
    /// may: one he left out may be signed out now, and one he adds later was never let in. Only Remove ends it.
    public func letting(_ account: String, see id: String, _ maySee: Bool, of accounts: [String]) -> SettingValue {
        change(id) { parts in
            let held = parts["allowed"]?.items.compactMap(\.text) ?? accounts
            let next = held.filter { $0 != account } + (maySee ? [account] : [])
            parts["allowed"] = .list(next.map { .string($0) })
        }
    }

    public func removing(_ id: String) -> SettingValue {
        change(id) { $0 = [:] }
    }

    /// Why an account can't be left out; nil when it can.
    public static func refusal(leavingOut account: String, of scope: AgentScope, accounts: [String], name: String)
        -> String?
    {
        if scope.starts == account { return "\(name) starts this work, so it must see it." }
        let others = accounts.filter { $0 != account && scope.mayBeSeen(by: $0) }
        return others.isEmpty ? "At least one AI must be able to see it." : nil
    }

    /// Whether another AI gets to see work it didn't before, which Life takes only after "Are you sure?"
    /// (`isScopesWideningOf`, `wire/settings/setting-definitions.ts`).
    public static func isWider(_ after: SettingValue, than before: SettingValue) -> Bool {
        let (was, now) = (AgentScopes(before), AgentScopes(after))
        return Set(was.all.keys).union(now.all.keys).contains { id in
            let (old, new) = (was.scope(id, named: []), now.scope(id, named: []))
            let startsAnew = new.selection != nil && new.selection != old.selection
            guard let allowed = old.allowed else { return startsAnew }
            return startsAnew || new.allowed.map { !$0.allSatisfy(allowed.contains) } ?? true
        }
    }

    private func change(_ id: String, _ change: (inout [String: SettingValue]) -> Void) -> SettingValue {
        var parts = if case .record(let parts)? = all[id] { parts } else { [String: SettingValue]() }
        change(&parts)
        var next = all
        next[id] = parts.isEmpty ? nil : .record(parts)
        return next.isEmpty ? .null : .record(next)
    }
}
