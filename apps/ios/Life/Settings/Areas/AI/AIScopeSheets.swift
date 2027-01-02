import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// The accounts AI by project tells apart: every one his agents can run on, and any he set that is signed out now.
private struct ScopeAccounts {
    let ids: [String]
    private let names: [String: String]
    private let overview: AIAccountsOverview?

    init(choices: [Setting.Choice], scopes: [AgentScope], overview: AIAccountsOverview?) {
        let listed = AgentMenu(choices: choices, value: .null).accounts.compactMap(\.agent)
        let set = scopes.flatMap { ($0.allowed ?? []) + ($0.area?.allowed ?? []) + [$0.starts].compactMap(\.self) }
        var seen: Set<String> = []
        ids = (listed.map(\.instanceId) + set).filter { seen.insert($0).inserted }
        names = Dictionary(listed.map { ($0.instanceId, $0.account) }) { first, _ in first }
        self.overview = overview
    }

    func name(_ id: String) -> String {
        names[id] ?? overview?.accounts?.first { $0.instanceId == id }?.label ?? DataRecipient.product(ofAccount: id)
    }

    func product(_ id: String) -> KnownProduct? {
        overview?.product(ofAccount: id, named: name(id)) ?? KnownProduct(id: id)
    }
}

/// AI by project: who may see each one's work, and who starts it.
struct AIScopesSheet: View {
    @State private var zoomScope = UUID()
    let close: () -> Void
    @State private var write = AIScopeWrite()
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        let setting = view?.setting(AgentScopes.key)
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            Text("Use another AI for Ask Life, an area or a project.").font(.titleLight).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
            if let view { AskLifeAI(view: view) }
            if let view, let setting, !setting.isUnavailable {
                SettingsGroupTitle(title: setting.label, isFirst: true)
                scopes(setting, in: view)
            } else if setting != nil {
                Text("Unknown").font(.rowTitle).foregroundStyle(Palette.fg)
            } else {
                ReadWait(state: settings[""])
            }
        }
        .disabled(life.isOutOfReach)
        .sheetScroll { SheetHeader(title: "Different AI for one thing", close: close) }
        .fittedSheet()
    }

    @ViewBuilder private func scopes(_ setting: Setting, in view: SettingsView) -> some View {
        let held = AgentScopes(setting.value)
        let names = view.agentScopes ?? []
        let list = held.list(named: names)
        let accounts = ScopeAccounts(choices: life.agentChoices, scopes: list, overview: view.aiOverview)
        if !list.isEmpty {
            VStack(spacing: Metrics.Spacing.row) {
                ForEach(list) { scope in
                    let scopeSource = zoomID(zoomScope, "scope-\(scope.id)")
                    Button {
                        door.open(.settings(.aiSheet(.scope(scope.id))), zoom: .from(scopeSource))
                    } label: {
                        AIScopeCard(scope: scope, accounts: accounts)
                    }
                    .buttonStyle(SpringPressStyle(pressedScale: 0.98))
                    .pageZoomSource(scopeSource)
                }
            }
        }
        let rest = held.rest(of: names)
        if !rest.isEmpty {
            AIChoiceLine(name: "Add a project or area") {
                RowMenu(
                    title: "Add a project or area",
                    choices: [(choice: nil, name: "Choose")]
                        + rest.map { (choice: String?.some($0.id), name: $0.name) },
                    selection: String?.none
                ) { id in
                    if let id { door.open(.settings(.aiSheet(.scope(id))), zoom: .system) }
                }
            }
        } else if view.agentScopes == nil {
            SettingsNoteLine(text: "Life can’t list your areas and projects right now.")
        }
        DefaultLine(word: "Same for every project", differs: !list.isEmpty) { reset(setting) }
        SettingsFailure(text: write.failure)
    }

    private func reset(_ setting: Setting) {
        door.open(
            .confirm(
                .init(
                    title: "Same AI for every project?",
                    message: "Each area and project goes back to your usual AI, and every AI may see its work.",
                    action: "Use default", isDestructive: true
                ) { write.send(setting, confirmed: true, life: life) { _ in .null } }), zoom: .system)
    }
}

/// Ask Life's own AI, when he wants one unlike the rest.
private struct AskLifeAI: View {
    let view: SettingsView
    @State private var edited: AgentMenu?
    @State private var acceptsRetention: String?
    @State private var isSaving = false
    @State private var failure: String?
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(LifeThread.self) private var thread: LifeThread?
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let setting = view.setting(SettingsMap.askLifeAI)
        let choices = (setting?.choices ?? []).filter { $0.value != .null }
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            SettingsGroupTitle(title: "Ask Life", isFirst: true)
            if let setting, !setting.isUnavailable, !choices.isEmpty {
                let menu = edited ?? AgentMenu(choices: choices, stored: setting.value)
                AIChoiceLines(menu: menu, usual: "Same as the rest") { next, accepted in
                    (edited, acceptsRetention, failure) = (next, accepted, nil)
                }
                .disabled(isSaving)
                if let edited {
                    Button("Save") { save(edited, setting) }
                        .buttonStyle(.pill(.filled, isBusy: isSaving))
                        .disabled(reachability.isOutOfReach || (edited.account != nil && edited.draft == nil))
                }
            } else {
                Text("Unknown").font(.line).foregroundStyle(Palette.muted)
            }
            if let note = AgentModelSummary(settings: view, mainSession: thread?.mainSession).askLifeSwitchNote {
                Text(note.text).font(.line).foregroundStyle(note.isFailed ? Palette.flag : Palette.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            SettingsFailure(text: failure)
        }
        .onChange(of: setting?.value) { (edited, acceptsRetention) = (nil, nil) }
    }

    private func save(_ menu: AgentMenu, _ setting: Setting) {
        let value = menu.account == nil ? .null : AISelection.forAskLife(menu.draft ?? .null)
        let accepted = menu.account == AIAccountChangeRequest.openRouter ? acceptsRetention : nil
        guard !isSaving else { return }
        if let accepted {
            (isSaving, failure) = (true, nil)
            Task {
                let ended = await settingsActions.changeSetting(
                    setting, to: value, confirmed: true, acceptsRetention: accepted)
                Motion.animate {
                    (failure, isSaving) = (ended.refusal, false)
                    if ended == .saved { (edited, acceptsRetention) = (nil, nil) }
                }
            }
            return
        }
        Optional(door).change(setting, to: value) { confirmed in
            guard !isSaving else { return }
            (isSaving, failure) = (true, nil)
            Task {
                let ended = await settingsActions.changeSetting(setting, to: value, confirmed: confirmed)
                Motion.animate {
                    (failure, isSaving) = (ended.refusal, false)
                    if ended == .saved { edited = nil }
                }
            }
        }
    }
}

/// Writes one part of `agentService.scopes` at a time, over what Life holds when it is sent.
@Observable private final class AIScopeWrite {
    private(set) var isBusy = false
    private(set) var failure: String?

    func refuse(_ why: String) { failure = why }

    func send(
        _ setting: Setting, confirmed: Bool, acceptsRetention: String? = nil, life: LifeStore,
        done: @escaping () -> Void = { /* nothing */  },
        by change: @escaping (SettingValue) -> SettingValue
    ) {
        guard !isBusy else { return }
        (isBusy, failure) = (true, nil)
        Task {
            let save = await life.changeSetting(
                setting, confirmed: confirmed, acceptsRetention: acceptsRetention, by: change)
            (isBusy, failure) = (false, save.refusal)
            if save == .saved { done() }
        }
    }
}

private struct AIScopeCard: View {
    let scope: AgentScope
    let accounts: ScopeAccounts

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.row) {
            AIRoom(scope: scope, accounts: accounts, isSmall: true)
            VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                Text(scope.name).font(.rowTitle).foregroundStyle(Palette.fg)
                Text(scope.words(naming: accounts.name)).font(.line).foregroundStyle(Palette.muted)
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(Metrics.Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

/// Who is in the room: the AIs that may see a project's work, the one that starts it ringed, those left out beside it.
private struct AIRoom: View {
    let scope: AgentScope
    let accounts: ScopeAccounts
    var isSmall = false

    var body: some View {
        let inside = accounts.ids.filter(scope.mayBeSeen)
        let outside = accounts.ids.filter { !scope.mayBeSeen(by: $0) }
        HStack(alignment: .center, spacing: Metrics.Spacing.row) {
            part(
                inside, words: scope.starts.map { "\(accounts.name($0)) starts" } ?? "Your usual AI starts",
                across: outside.isEmpty ? 4 : isSmall ? 3 : 2
            )
            .frame(maxWidth: isSmall ? nil : .infinity)
            .background(Palette.tint, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
            if !outside.isEmpty { part(outside, words: "Can’t see it", across: 2).opacity(Metrics.Opacity.dim) }
        }
        .motion(Motion.standard, value: scope)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(spoken(inside, outside))
        .accessibilityHidden(isSmall)
        .accessibilityAddTraits(.isImage)
    }

    /// Two side by side when some are left out, so both fit the narrowest phone; else as many as fit alone.
    private func part(_ ids: [String], words: String, across: Int) -> some View {
        VStack(spacing: Metrics.Spacing.row) {
            ForEach(Array(stride(from: 0, to: ids.count, by: across)), id: \.self) { first in
                HStack(spacing: Metrics.Spacing.compact) {
                    ForEach(ids[first..<min(first + across, ids.count)], id: \.self) { mark($0) }
                }
            }
            if !isSmall {
                SettingsNoteLine(text: words)
            }
        }
        .padding(isSmall ? Metrics.Spacing.s : Metrics.Spacing.content)
    }

    private func mark(_ id: String) -> some View {
        ProductTile(
            product: accounts.product(id), name: accounts.name(id),
            size: isSmall ? Metrics.Settings.roomMark : Metrics.Settings.mapDisc, isRound: true
        )
        .padding(Metrics.Spacing.xs)
        .overlay {
            if id == scope.starts {
                Circle().strokeBorder(Palette.ai, lineWidth: isSmall ? Metrics.Spacing.optical : Metrics.Spacing.tight)
            }
        }
    }

    private func spoken(_ inside: [String], _ outside: [String]) -> String {
        func names(_ ids: [String]) -> String { ids.map(accounts.name).formatted(.list(type: .and)) }
        let starts = scope.starts.map { "\(accounts.name($0)) starts." } ?? "Your usual AI starts."
        let left = outside.isEmpty ? "" : " \(names(outside)) can’t see it."
        return "\(starts) \(names(inside)) may see it.\(left)"
    }
}

/// One area or project: who starts its work, and which AIs may see it.
struct AIScopeSheet: View {
    let id: String
    let close: () -> Void
    @State private var write = AIScopeWrite()
    /// Who starts, before Save: Life takes one whole choice.
    @State private var edited: AgentMenu?
    @State private var acceptsRetention: String?
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        let setting = view?.setting(AgentScopes.key)
        let held = AgentScopes(setting?.value ?? .null)
        let scope = held.scope(id, named: view?.agentScopes ?? [])
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let view, let setting, !setting.isUnavailable {
                let accounts = ScopeAccounts(choices: life.agentChoices, scopes: [scope], overview: view.aiOverview)
                AIRoom(scope: scope, accounts: accounts)
                starts(scope, setting, usual: view.aiOverview?.agents.instanceId, named: accounts.name)
                maySee(scope, setting, accounts)
                SettingsFailure(text: write.failure)
                if scope.allowed != nil || scope.selection != nil {
                    Button("Remove") { remove(scope, setting) }.buttonStyle(.pill(.quiet)).disabled(write.isBusy)
                }
            } else if setting != nil {
                Text("Unknown").font(.rowTitle).foregroundStyle(Palette.fg)
            } else {
                ReadWait(state: settings[""])
            }
        }
        .disabled(life.isOutOfReach)
        .sheetScroll { SheetHeader(title: scope.name, close: close) }
        .fittedSheet()
        .onChange(of: setting?.value) { (edited, acceptsRetention) = (nil, nil) }
    }

    @ViewBuilder private func starts(
        _ scope: AgentScope, _ setting: Setting, usual: String?, named name: (String) -> String
    ) -> some View {
        let menu = edited ?? AgentMenu(choices: life.agentChoices, stored: scope.selection ?? .null)
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            SettingsGroupTitle(title: "Starts on", isFirst: true)
            AIChoiceLines(
                menu: menu, usual: scope.area?.starts == nil ? "Usual AI" : "Same as its area", only: scope.only
            ) { next, accepted in (edited, acceptsRetention) = (next, accepted) }
            if scope.picked == nil, let first = scope.area?.starts ?? usual, !scope.mayBeSeen(by: first) {
                SettingsNoteLine(
                    text:
                        "\(name(first)) would start this work, but can’t see it. Choose who starts it."
                )
            }
        }
        .disabled(write.isBusy)
        if let edited {
            Button("Save") { save(edited, setting, scope) }.buttonStyle(.pill(.filled, isBusy: write.isBusy))
        }
    }

    private func maySee(_ scope: AgentScope, _ setting: Setting, _ accounts: ScopeAccounts) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
            SettingsGroupTitle(title: "May see its work", isFirst: true)
            ForEach(accounts.ids, id: \.self) { account in
                let name = accounts.name(account)
                HStack(spacing: Metrics.Spacing.m) {
                    ProductTile(product: accounts.product(account), name: name)
                    Text(name).font(.rowTitle).foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityHidden(true)
                    RowSwitch(title: name, isOn: scope.mayBeSeen(by: account)) { maySee in
                        allow(account, maySee, scope, setting, accounts)
                    }
                    .disabled(scope.isLeftOutByArea(account))
                }
                .frame(minHeight: Metrics.tapTarget)
            }
            if let area = scope.area, area.allowed != nil {
                Text("\(area.name) limits this too. An AI it leaves out can’t be let in here.").font(.line)
                    .foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
            }
            // What the list stops, and what it doesn't (`agentService.scopes`).
            Text("An AI left out is never handed this work. Agents on it can still read your memory.").font(.line)
                .foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
        }
        .disabled(write.isBusy)
    }

    private func save(_ menu: AgentMenu, _ setting: Setting, _ scope: AgentScope) {
        let selection = menu.account == nil ? .null : menu.draft ?? .null
        let accepted = menu.account == AIAccountChangeRequest.openRouter ? acceptsRetention : nil
        send(
            setting, title: "Change who starts?",
            message: "This AI is then sent the work of \(scope.name), and what it needs from your memory.",
            acceptsRetention: accepted
        ) { AgentScopes($0).starting(scope.id, on: selection) }
    }

    private func allow(
        _ account: String, _ maySee: Bool, _ scope: AgentScope, _ setting: Setting, _ accounts: ScopeAccounts
    ) {
        let name = accounts.name(account)
        if !maySee,
            let why = AgentScopes.refusal(leavingOut: account, of: scope, accounts: accounts.ids, name: name)
        {
            write.refuse(why)
            return
        }
        send(
            setting, title: "Let \(name) see it?",
            message: "Agents on \(name) may then be handed the work of \(scope.name)."
        ) { AgentScopes($0).letting(account, see: scope.id, maySee, of: accounts.ids) }
    }

    /// Asks first when another AI gets to see more; Life refuses it otherwise.
    private func send(
        _ setting: Setting, title: String, message: String, acceptsRetention: String? = nil,
        by change: @escaping (SettingValue) -> SettingValue
    ) {
        if let acceptsRetention {
            write.send(setting, confirmed: true, acceptsRetention: acceptsRetention, life: life, by: change)
            return
        }
        guard AgentScopes.isWider(change(setting.value), than: setting.value) else {
            write.send(setting, confirmed: false, life: life, by: change)
            return
        }
        door.open(
            .confirm(
                .init(title: title, message: message, action: "Change") {
                    write.send(setting, confirmed: true, life: life, by: change)
                }), zoom: .system)
    }

    private func remove(_ scope: AgentScope, _ setting: Setting) {
        door.open(
            .confirm(
                .init(
                    title: "Remove \(scope.name)?",
                    message: scope.afterRemoval, action: "Remove",
                    isDestructive: true
                ) {
                    write.send(setting, confirmed: true, life: life, done: close) { AgentScopes($0).removing(scope.id) }
                }), zoom: .system)
    }
}

#if DEBUG
    #Preview("AI by project") { AIPreview.showing(.normal) { AIScopesSheet(close: { /* made up */  }) } }
    #Preview("AI by project, dark") {
        AIPreview.showing(.normal) { AIScopesSheet(close: { /* made up */  }) }.preferredColorScheme(.dark)
    }
    #Preview("AI by project, long names") { AIPreview.showing(.long) { AIScopesSheet(close: { /* made up */  }) } }
    #Preview("AI by project, unknown") { AIPreview.showing(.unknown) { AIScopesSheet(close: { /* made up */  }) } }
    #Preview("AI by project, not read yet") { AIPreview.showing(.empty) { AIScopesSheet(close: { /* made up */  }) } }
    #Preview("One project") {
        AIPreview.showing(.normal) { AIScopeSheet(id: "project:kitchen", close: { /* made up */  }) }
    }
    #Preview("One project, nothing set") {
        AIPreview.showing(.normal) { AIScopeSheet(id: "project:trip", close: { /* made up */  }) }
    }
    #Preview("One project, largest text") {
        AIPreview.showing(.normal) { AIScopeSheet(id: "project:kitchen", close: { /* made up */  }) }
            .dynamicTypeSize(.accessibility5)
    }
#endif
