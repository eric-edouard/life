import LifeConnector
import LifeUI
import SwiftUI

// What a section's page shows beside its settings, from the same `read_settings` (and Agents' `read_registered_agents`):
// Appearance's Text and spacing, Profile's editors and Agents' list before them; Devices and pairing's paired apps and
// Agents' repos after. Their words are Gemini's (owner, 9 Dec 2026); a section's own words stay Life's.

/// The parts of section `id` drawn before (`isBefore`) or after its settings.
struct SettingsSectionParts: View {
    let id: String
    let isBefore: Bool
    @Binding var path: [SettingsPath]
    @Environment(LifeStore.self) private var life

    var body: some View {
        let view = life.settings.value
        switch (id, isBefore) {
        case ("notifications", false):
            opening(title: "Messaging", detail: "Per-network alert levels") { .section("messaging") }
        case ("appearance", true):
            opening(title: "Text and spacing") { .textAndSpacing }
        case ("profile", true):
            if let profile = view?.profile { ProfileRows(profile: profile, path: $path) }
        case ("agents", true):
            YourAgents(path: $path)
        case ("agents", false):
            if let view { AgentPostRepos(repos: view.agentPostRepos) }
        case ("devicesAndPairing", false):
            if let view { PairedApps(apps: view.pairedApps) }
        default:
            EmptyView()
        }
    }

    /// One row pushing its page.
    private func opening(title: String, detail: String? = nil, _ page: () -> SettingsPath) -> some View {
        NavigationLink(value: page()) {
            Row(title: title, detail: detail, isInList: true) { RowValue() }
        }
        .buttonStyle(.groupedRow(at: 0, of: 1))
        .padding(.horizontal, -Metrics.gutter)
    }
}

/// A section's Mac steps, each with its status as Life reads it: done calm, waiting subtle, needed or broken in `flag`
/// with "On your Mac", which opens it there.
struct MacStepRows: View {
    let steps: [MacStep]
    let words: MacStepWords
    @Environment(LifeStore.self) private var life
    @State private var opening: String?
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            ForEach(steps) { step in
                VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                    HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
                        Text(step.label).font(.rowTitle).foregroundStyle(Palette.fg)
                        Spacer(minLength: 0)
                        if let word = words.word(step.status) {
                            Text(word).font(.line).foregroundStyle(color(step.status))
                        }
                    }
                    if let caption = step.caption { Text(caption).font(.line).foregroundStyle(Palette.muted) }
                    if step.status.needsHim || step.canOpen {
                        HStack(spacing: Metrics.Spacing.s) {
                            Button {
                                open(step)
                            } label: {
                                Text(step.status.needsHim ? words.button : "Open").foregroundStyle(
                                    step.status.needsHim ? Palette.flag : Palette.fg)
                            }
                            .buttonStyle(.pill(.quiet, size: .compact, isBusy: opening == step.id)).fixedSize()
                            .accessibilityIdentifier(AID.macStep(step.id))
                            Text(words.buttonCaption).font(.line).foregroundStyle(Palette.muted)
                        }
                        .padding(.top, Metrics.Spacing.xs)
                    }
                }
            }
            if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
        }
        .disabled(life.isOutOfReach)
    }

    private func color(_ status: MacStep.Status) -> Color {
        switch status {
        case .needed, .broken: Palette.flag
        case .waiting: Palette.faint
        case .done, .unknown: Palette.muted
        }
    }

    private func open(_ step: MacStep) {
        (opening, failure) = (step.id, nil)
        Task {
            failure = await life.openMacStep(step.id)
            opening = nil
        }
    }
}

/// A part's heading and its rows, or its empty line.
private struct Part<Content: View>: View {
    let title: String
    var empty: String?
    var caption: String?
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Caps(title).accessibilityAddTraits(.isHeader)
            if let empty {
                Text(empty).font(.line).foregroundStyle(Palette.muted)
            } else {
                content.padding(.horizontal, -Metrics.gutter)
            }
            if let caption { Text(caption).font(.line).foregroundStyle(Palette.muted) }
        }
    }
}

/// His paired apps, each revoked after "Are you sure?".
private struct PairedApps: View {
    let apps: [PairedApp]
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @State private var revoking: String?
    @State private var failure: String?

    var body: some View {
        Part(title: "Paired apps", empty: apps.isEmpty ? "No other apps paired yet." : nil) {
            RowGroup {
                ForEach(apps) { app in
                    Row(title: app.name, detail: detail(app)) {
                        RowButton(title: "Revoke", isBusy: revoking == app.client) { confirm(app) }
                            .accessibilityIdentifier(AID.pairedAppRevoke(app.client))
                    }
                }
            }
        }
        .disabled(life.isOutOfReach)
        if let failure { Text(failure).font(.line).foregroundStyle(Palette.flag) }
    }

    private func detail(_ app: PairedApp) -> String? {
        [app.isPhone ? "Phone" : nil, app.agent == nil ? nil : "Agent"].compactMap(\.self).joined(separator: " · ")
            .nilIfEmpty
    }

    private func confirm(_ app: PairedApp) {
        door?.open(
            .confirm(
                .init(
                    title: "Revoke this app?",
                    message: "It loses access right away. Pairing it again takes a new code on your computer.",
                    action: "Revoke", isDestructive: true
                ) {
                    (revoking, failure) = (app.client, nil)
                    Task {
                        failure = await life.revokePairedApp(app.client)
                        revoking = nil
                    }
                }))
    }
}

/// The repos his agents may post to, read-only: changed in his Mac's terminal.
private struct AgentPostRepos: View {
    let repos: [String]

    var body: some View {
        Part(
            title: "Repos agents may post to", empty: repos.isEmpty ? "None allowed." : nil,
            caption: "Change this in your computer's terminal with bun life send-guard repos."
        ) {
            RowGroup {
                ForEach(repos, id: \.self) { Row(title: $0) }
            }
        }
    }
}

/// His registered agents, each opening its page; read when the page opens.
private struct YourAgents: View {
    @Binding var path: [SettingsPath]
    @Environment(LifeStore.self) private var life

    var body: some View {
        let agents = life.agents.value?.agents.filter { !$0.isOver }
        Part(title: "Your agents", empty: agents?.isEmpty == true ? "No agents set up yet." : nil) {
            if let agents {
                VStack(spacing: 0) {
                    ForEach(Array(agents.enumerated()), id: \.element.id) { index, agent in
                        NavigationLink(value: SettingsPath.agent(agent.id)) {
                            Row(title: agent.name ?? agent.title, detail: AgentPage.status(agent), isInList: true) {
                                RowValue()
                            }
                        }
                        .buttonStyle(.groupedRow(at: index, of: agents.count))
                    }
                }
            } else {
                ReadWait(state: life.agents)
            }
        }
        .task { await life.refreshRegisteredAgents() }
    }
}

/// Profile's editors, each pushing its page, from his directory as `read_settings` gives it.
private struct ProfileRows: View {
    let profile: ProfileSummary
    @Binding var path: [SettingsPath]

    var body: some View {
        VStack(spacing: 0) {
            let parts = ProfilePart.allCases
            ForEach(Array(parts.enumerated()), id: \.element) { index, part in
                NavigationLink(value: SettingsPath.profile(part)) {
                    Row(title: part.title, detail: part.summary(profile), isInList: true) { RowValue() }
                }
                .buttonStyle(.groupedRow(at: index, of: parts.count))
            }
        }
        .padding(.horizontal, -Metrics.gutter)
    }
}
