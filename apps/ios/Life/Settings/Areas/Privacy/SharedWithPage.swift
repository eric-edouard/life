import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// What one company receives now, and what it never does. Every line is SECURITY.md's, "What leaves the Mac".
struct SharedWithPage: View {
    let id: String
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<RegisteredAgents>.self) private var agentsRead
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        let recipient = view.flatMap { view in
            DataRecipient.all(in: view, overview: view.aiOverview, agents: agentsRead.value).recipients
                .first { $0.id == id }
        }
        SettingsPageScaffold(title: recipient.map { "Shared with \($0.name)" } ?? "Data sharing", ask: .privacy) {
            if let view, let recipient {
                switch recipient.kind {
                case .ai, .someAgents, .memoryAndSomeAgents: ai(recipient, view)
                case .microsoft: microsoft(view)
                case .apple: apple(view)
                case .developer: EmptyView()
                }
            } else if view != nil, agentsRead.value == nil {
                ReadWait(state: agentsRead[""])
            } else if view != nil {
                Text("Nothing is shared with it now.").font(.titleLight).foregroundStyle(Palette.muted)
            } else {
                ReadWait(state: settings[""])
            }
        }
    }

    @ViewBuilder private func ai(_ recipient: DataRecipient, _ view: SettingsView) -> some View {
        let memory =
            recipient.buildsMemory
            ? [
                "New notes, mails and messages, with images and files in them", "Conversations near your pendant",
                "What you say after “Hey Life”", "Where you were each day",
            ] + [DataRecipient.memoryFromPhone(in: view)].compactMap(\.self) : []
        let agents =
            recipient.runsAgents ? ["Your questions and tasks", "What Life finds in your memory for them"] : []
        let history =
            recipient.readsHistory ? ["Your older messages, mails and notes, and the chats you import"] : []
        let portraits =
            recipient.drawsPortraits
            ? ["Names, stories and monthly summaries of people, with short quotes, for their portraits"] : []
        ReceivedList(items: memory + agents + history + portraits)
        if recipient.buildsMemory || recipient.runsAgents {
            SharedExample(quotes: recipient.buildsMemory ? SharedExample.memory : SharedExample.agents)
        }
        if recipient.runsAgents {
            Text("An agent can read anything in your memory that its task needs.").font(.line)
                .foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
        } else if let notShared = DataRecipient.notShared(with: recipient, in: view) {
            NotShared(what: notShared)
        }
        DataKept(words: terms(recipient, view).dataKept)
        if recipient.buildsMemory {
            SettingsRowButton(
                title: view.setting("engine")?.label ?? "Memory AI",
                zooming: { door.openSettings(.ai(.memory), zoom: .from($0)) }
            )
        }
        if recipient.readsHistory, let setting = view.setting(DataRecipient.historyKey) {
            SettingsRowButton(
                title: setting.label, detail: setting.now, id: AID.settingsRow(setting.key),
                zooming: { door.openSetting(setting, zoom: .from($0)) }
            )
        }
        if recipient.drawsPortraits, let setting = view.setting(DataRecipient.portraitsKey) {
            SettingsRowButton(
                title: setting.label, detail: setting.now, id: AID.settingsRow(setting.key),
                zooming: { door.openSetting(setting, zoom: .from($0)) }
            )
        }
        if recipient.kind == .someAgents || recipient.kind == .memoryAndSomeAgents {
            if let scopes = view.setting("agentService.scopes") {
                SettingsRowButton(title: scopes.label, zooming: { door.openSetting(scopes, zoom: .from($0)) })
            }
            SettingsRowButton(title: "Agents", zooming: { door.openSettings(.agents, zoom: .from($0)) })
        } else if recipient.runsAgents {
            SettingsRowButton(
                title: view.setting("agentService.defaultSelection")?.label ?? "Agent AI",
                zooming: { door.openSettings(.ai(.agents), zoom: .from($0)) }
            )
        }
    }

    private func terms(_ recipient: DataRecipient, _ view: SettingsView) -> AccountTerms {
        let memoryIsOpenRouter = recipient.buildsMemory && view.aiOverview?.memory.engine == "openrouter"
        let agentDriver = view.aiOverview?.accounts?.first { $0.instanceId == recipient.id }?.driver
        let agentIsOpenRouter =
            recipient.runsAgents
            && (recipient.id == AIAccountChangeRequest.openRouter || agentDriver == "pi" || agentDriver == "openrouter")
        if memoryIsOpenRouter || agentIsOpenRouter {
            let retention = view.openRouterRetention(buildsMemory: memoryIsOpenRouter, runsAgents: agentIsOpenRouter)
            return AccountTerms("openrouter", openRouterRetention: retention)
        }
        if recipient.buildsMemory { return AccountTerms(view.aiOverview?.memory.engine) }
        if recipient.runsAgents { return AccountTerms(agentDriver) }
        return AccountTerms(recipient.id)
    }

    @ViewBuilder private func microsoft(_ view: SettingsView) -> some View {
        let (received, notShared) = DataRecipient.microsoftShared(in: view)
        ReceivedList(items: received)
        NotShared(what: notShared)
        SettingsAside(
            text:
                "OpenRouter passes audio and up to 100 spelling hints to Microsoft. Hints can include your custom words, names and nicknames."
        )
        ForEach(DataRecipient.speechKeys.compactMap(view.setting)) { setting in
            SettingsRowButton(
                title: setting.label, detail: setting.now, id: AID.settingsRow(setting.key),
                zooming: { door.openSetting(setting, zoom: .from($0)) }
            )
        }
    }

    @ViewBuilder private func apple(_ view: SettingsView) -> some View {
        let siri = view.setting("phone.siri")
        ReceivedList(
            items: [
                "That Life has something for you",
                "A “Hey Life” question and the first line of its answer",
                siri?.value.isOn == false
                    ? nil : "What you ask through Siri, its answer, and names of people close to you",
                "Places, to find their address, if Life may use your location",
            ].compactMap(\.self))
        NotShared(what: "Pendant recordings")
        SettingsAside(
            text:
                "Except for “Hey Life”, notification text goes from your computer to your phone, not through Apple. Notifications also pass through Life’s own relay."
        )
        if let siri {
            SettingsRowButton(
                title: siri.label, detail: siri.now, id: AID.settingsRow(siri.key),
                zooming: { door.openSetting(siri, zoom: .from($0)) }
            )
        }
    }
}

/// What reaches services that only carry, fetch or publish something, said once.
struct OtherServicesSheet: View {
    let close: () -> Void

    /// In the order he meets them. Each is SECURITY.md's.
    private static let services: [(name: String, gets: String)] = [
        (
            "Connection",
            "Your phone reaches your computer through a relay. It is encrypted, so the relay can’t read it."
        ),
        (
            "Web address",
            "The relay for your address on the web sees when it is used and from where, never what is said."
        ),
        ("Updates", "GitHub and Apple see that Life looks for a new version."),
        ("Downloads", "Hugging Face sees your computer’s internet address when it fetches a speech or search model."),
        ("Messaging apps and mail", "They get what you send, and read receipts and typing where you turned them on."),
        (
            "Google Calendar and Tasks",
            "They get the appointments Life adds, your past days with where you were and the apps you used, and your to-dos, where you chose Google for them."
        ),
        (
            "Notifications",
            "Life’s relay and Apple carry them. While Life works on something you asked, they can read your words, its steps, the first line of its answer and your agents’ tasks. Other notifications carry no words."
        ),
        (
            "Emails to you",
            "Google delivers Life’s nightly report from your account to itself, if you turn that on."
        ),
        (
            "Pages you publish",
            "Anyone with the link can open the page, until you ask Life to take it down."
        ),
        ("Websites you sign in to", "They get the login you agreed to use there."),
        ("1Password", "If you connect it, your computer asks 1Password for the logins in the vault you chose."),
        (
            "Backup",
            "Your cloud folder holds an encrypted copy, if you set up backup. Its key is kept in iCloud Keychain if you use it, encrypted so Apple can’t read it."
        ),
    ]

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            ForEach(Self.services, id: \.name) { service in
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    Text(service.name).font(.rowTitle).foregroundStyle(Palette.fg)
                    Text(service.gets).font(.line).foregroundStyle(Palette.muted)
                }
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
            }
        }
        .sheetScroll { SheetHeader(title: "Other services", close: close) }
        .fittedSheet()
    }
}

#if DEBUG
    #Preview("Shared with memory’s AI") { PrivacyPreview { SharedWithPage(id: "memory") } }
    #Preview("Shared with an agents’ AI") { PrivacyPreview { SharedWithPage(id: "a") } }
    #Preview("Shared with Microsoft") { PrivacyPreview(.long) { SharedWithPage(id: "microsoft") } }
    #Preview("Shared with Apple") { PrivacyPreview { SharedWithPage(id: "apple") } }
    #Preview("Shared with nobody now") { PrivacyPreview(.empty) { SharedWithPage(id: "gone") } }
    #Preview("Shared with, unknown") { PrivacyPreview(.unknown) { SharedWithPage(id: "apple") } }
    #Preview("Other services") { OtherServicesSheet { /* made up */  } }
#endif
