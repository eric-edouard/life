import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Which AI answers him and works for him: slide to another account, then use it, on its own default model until he
/// picks one.
struct AgentAIPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var picked: String?
    @State private var change = AISwitch(SettingsMap.agentAI)

    var body: some View {
        let view = settings.value
        let setting = view?.setting(SettingsMap.agentAI)
        let known = setting?.isUnavailable == true ? nil : setting
        PicturePage(title: setting?.label ?? "Agent AI", subtitle: "Which AI answers and works for you?") {
            if let view, let known {
                choice(known, in: view)
            } else if view != nil {
                Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
            } else {
                ReadWait(state: settings[""])
            }
        } picture: {
            if let view, let known { picture(known, in: view) }
        } choices: {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                ForEach(notes(view?.aiOverview), id: \.self) { SettingsNoteLine(text: $0) }
                AISignIn(section: "agents")
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    if let setting {
                        SettingsRowButton(
                            title: "Model and effort",
                            detail: AISelection(setting.value)?.words(in: setting.choices ?? [], withAccount: false)
                                ?? view?.aiOverview?.agents.effectiveWords ?? setting.now
                        ) { door.open(.aiSheet(.model(.agents))) }
                    }
                    if let ask = view?.setting(SettingsMap.askLifeAI) {
                        SettingsRowButton(
                            title: ask.label, detail: ask.now, id: AID.settingsRow(ask.key)
                        ) { door.open(.aiSheet(.model(.askLife))) }
                    }
                }
            }
        }
        .task { await life.refreshSettings() }
    }

    /// The account in use, and every one he can pick by its id and name.
    private func accounts(_ setting: Setting, in view: SettingsView) -> (inUse: String?, all: [(String, String)]) {
        let inUse = AISelection(setting.value)?.instanceId ?? view.aiOverview?.agents.instanceId
        let listed = AgentMenu(choices: setting.choices ?? [], value: .null).accounts.compactMap(\.agent)
        // The account in use stays in the choice when T3 no longer lists it.
        let gone = inUse.flatMap { id in listed.contains(where: { $0.instanceId == id }) ? nil : id }
        let accounts: [(String, String)] =
            listed.map { ($0.instanceId, $0.account) }
            + [gone].compactMap(\.self).map { id in
                (id, view.aiOverview?.accounts?.first { $0.instanceId == id }?.label ?? id)
            }
        return (inUse, accounts)
    }

    @ViewBuilder private func choice(_ setting: Setting, in view: SettingsView) -> some View {
        let (inUse, accounts) = accounts(setting, in: view)
        let shown = picked ?? inUse
        if accounts.isEmpty {
            Text("No AI account is signed in on your computer.").font(.titleLight).foregroundStyle(Palette.muted)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            AIAccountChoice(
                label: setting.label, choices: accounts.map { ($0.0, $0.1) }, selection: shown, now: inUse,
                nowName: accounts.first { $0.0 == inUse }?.1 ?? "", change: change
            ) {
                picked = $0
            } use: {
                guard let shown else { return }
                change.use(
                    AISelection.account(shown), named: accounts.first { $0.0 == shown }?.1 ?? shown, life: life,
                    door: door
                ) { picked = nil }
            }
        }
    }

    @ViewBuilder private func picture(_ setting: Setting, in view: SettingsView) -> some View {
        let (inUse, accounts) = accounts(setting, in: view)
        if let shown = picked ?? inUse, let name = accounts.first(where: { $0.0 == shown })?.1 {
            let terms = AccountTerms(view.aiOverview?.accounts?.first { $0.instanceId == shown }?.driver)
            ExampleFigure(
                caption: "Example",
                spoken: "Your questions go to \(name). Data kept: \(terms.dataKept). Price: \(terms.price)."
            ) {
                HandedToAIPicture(
                    words: ["“When is my train?”", "“Find a dentist”"],
                    product: view.aiOverview?.product(ofAccount: shown, named: name) ?? KnownProduct(appName: name),
                    name: name,
                    facts: [("Data kept", terms.dataKept), ("Price", terms.price)])
            }
        }
    }

    /// What Life says stands in the way: a switch under way or failed, an account not ready.
    private func notes(_ overview: AIAccountsOverview?) -> [String] {
        guard let overview else { return [] }
        let moving = overview.askLife.switch.map { change in
            change.status == .failed
                ? "Ask Life could not switch to \(change.target): \(change.reason)"
                : "Ask Life is switching to \(change.target): \(change.reason)"
        }
        var said: [String] = []
        for note in [moving, overview.askLife.status, overview.agents.status].compactMap(\.self)
        where !said.contains(note) { said.append(note) }
        return said
    }
}

#if DEBUG
    #Preview("Normal") { AIPreview.page(.normal) { AgentAIPage() } }
    #Preview("Long names") { AIPreview.page(.long) { AgentAIPage() } }
    #Preview("Agent AI, Duo sideways", traits: .fixedLayout(width: 852, height: 786)) {
        AIPreview.page(.normal) { AgentAIPage() }
    }
    #Preview("Unknown") { AIPreview.page(.unknown) { AgentAIPage() } }
    #Preview("Not read yet") { AIPreview.page(.empty) { AgentAIPage() } }
#endif
