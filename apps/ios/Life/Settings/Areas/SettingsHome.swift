import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Settings' first screen: how Life is, its three things, and the four areas in pictures. What needs him leads.
struct SettingsHome: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(ReadStore<IntegrationList>.self) private var integrationsRead
    @Environment(ReadStore<RegisteredAgents>.self) private var agentsRead
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.dynamicTypeSize) private var size
    @State private var scope = UUID()
    @State private var accounts: [AccountShare]?
    @State private var hasReadAccounts = false

    var body: some View {
        let problem = SettingsProblem.first(
            outOfReach: life.whyOutOfReach, in: settingsRead.value, integrationsRead.value)
        let view = settingsRead.value
        SettingsPageScaffold(
            title: problem?.title ?? calm(view),
            titleFont: (problem?.title.count ?? 0) > 18 ? .largeTitle : .settingsState, question: problem?.why,
            bar: GlanceCopy.settings, ask: .home
        ) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                if let problem, let fix = problem.fix { SettingsProblemCard(problem: problem, fix: fix) }
                things(view)
                let isReading = settingsRead[""].isAwaitingFirstValue
                let columns = Array(
                    repeating: GridItem(.flexible(), spacing: Metrics.Spacing.row),
                    count: size.isAccessibilitySize ? 1 : 2)
                LazyVGrid(columns: columns, spacing: Metrics.Spacing.row) {
                    tile(
                        .interruptions, InterruptionLevel.now(in: view)?.title, isReading: isReading,
                        spoken: "The picture is an example"
                    ) {
                        InterruptionsPicture(level: .now(in: view))
                    }
                    tile(.automation, automationTitle(view), isReading: isReading) {
                        AutomationPicture(parts: view?.automationParts)
                    }
                    tile(.aiUsage, accounts.flatMap(AccountShare.line), isReading: !hasReadAccounts) {
                        UsagePicture(accounts: accounts ?? [])
                    }
                    tile(
                        .privacy, sharing(view), isReading: isReading || agentsRead[""].isAwaitingFirstValue
                    ) { SharingPicture().frame(maxWidth: .infinity) }
                }
            }
        }
        .notesOpening(.settings)
        .task {
            async let settings: Void = life.refreshSettings()
            async let integrations: Void = life.refreshIntegrations()
            async let agents: Void = life.refreshRegisteredAgents()
            async let shares = life.readAccountShares()
            let read = await shares
            Motion.animate {
                if let read { accounts = read }
                hasReadAccounts = true
            }
            _ = await (settings, integrations, agents)
        }
    }

    /// "All good" only once everything a problem is read from has been.
    private func calm(_ view: SettingsView?) -> String {
        if view != nil, integrationsRead.value != nil { return "All good" }
        return settingsRead[""].isAwaitingFirstValue || integrationsRead[""].isAwaitingFirstValue
            ? "One moment" : "Unknown right now"
    }

    private func things(_ view: SettingsView?) -> some View {
        HStack(alignment: .bottom, spacing: Metrics.Spacing.row) {
            thing(.pendant) {
                PendantPicture(light: light(view)).frame(height: Metrics.Settings.pendant)
            }
            thing(.phone) { HandsetPicture().frame(height: Metrics.Settings.handset) }
            thing(.computer) {
                LaptopPicture(screen: life.isOutOfReach ? .dark : .life)
                    .frame(maxWidth: Metrics.Settings.laptop)
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func thing<Picture: View>(_ area: SettingsArea, @ViewBuilder picture: () -> Picture) -> some View {
        let id = zoomID(scope, area.rawValue)
        return Button {
            door.openSettings(.area(area), zoomFrom: id)
        } label: {
            VStack(spacing: Metrics.Spacing.row) {
                picture()
                Text(area.title).font(.lineStrong).foregroundStyle(Palette.fg)
                    .accessibleLineLimit().minimumScaleFactor(0.6)
            }
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.96))
        .pageZoomSource(id)
        .frame(maxWidth: .infinity, alignment: .bottom)
        .accessibilityLabel(area.title)
        .accessibilityIdentifier(AID.settingsArea(area.rawValue))
    }

    /// `now` is nil when unknown; while it is still being read, its line stays empty.
    private func tile<Picture: View>(
        _ area: SettingsArea, _ now: String?, isReading: Bool, spoken: String? = nil,
        @ViewBuilder picture: () -> Picture
    ) -> some View {
        let id = zoomID(scope, area.rawValue)
        let words = now ?? (isReading ? nil : "Unknown")
        return Button {
            door.openSettings(.area(area), zoomFrom: id)
        } label: {
            VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                picture().frame(height: Metrics.Settings.tilePicture)
                Spacer(minLength: Metrics.Spacing.m)
                Text(area.title).font(.rowTitle).foregroundStyle(Palette.fg)
                Text(words ?? " ").font(.line).foregroundStyle(Palette.muted)
            }
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, minHeight: Metrics.Settings.tile - Metrics.Spacing.l * 2, alignment: .leading)
            .padding(Metrics.Spacing.l)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .pageZoomSource(id)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([area.title, words, spoken].compactMap(\.self).joined(separator: ", "))
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier(AID.settingsArea(area.rawValue))
    }

    private func automationTitle(_ view: SettingsView?) -> String? {
        guard let automation = view?.automation else { return nil }
        return automation.level == .custom
            ? "Custom" : automation.levels.first { $0.id == automation.level }?.label
    }

    /// The pendant's light as he set it; dark while Life hasn't said.
    private func light(_ view: SettingsView?) -> Double {
        guard let phone = view?.phone, phone.isPendantLightOff != true, let level = phone.pendantLight else { return 0 }
        return PendantPicture.light(level: level)
    }

    /// Everyone on Privacy's map, counted; a count Life can't be sure of is not given.
    private func sharing(_ view: SettingsView?) -> String? {
        guard let view, let agents = agentsRead.value else { return nil }
        let shared = DataRecipient.all(in: view, overview: view.aiOverview, agents: agents)
        guard shared.unknown.isEmpty else { return "Partly unknown" }
        return shared.recipients.count == 1 ? "1 service gets data" : "\(shared.recipients.count) services get data"
    }
}

/// Three made-up notifications, those the level lets through lit.
private struct InterruptionsPicture: View {
    let level: InterruptionLevel?

    private static let examples = ["Dentist needs a yes", "Nadia answered", "A parcel arrives"]

    var body: some View {
        let lit = level?.openness ?? 0
        VStack(alignment: .leading, spacing: Metrics.Spacing.compact) {
            Text("Example").font(.meta).foregroundStyle(Palette.muted)
            ForEach(Array(Self.examples.enumerated()), id: \.element) { index, words in
                let isLit = index < lit
                Text(words).font(isLit ? .metaStrong : .meta).foregroundStyle(isLit ? Palette.fg : Palette.muted)
                    .accessibleLineLimit().minimumScaleFactor(0.8)
                    .padding(.horizontal, Metrics.Spacing.s)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                    .background(isLit ? Palette.line : Palette.wash, in: .rect(cornerRadius: Metrics.Spacing.s))
            }
        }
        // A picture of fixed height: its words grow only as far as it holds them.
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .accessibilityHidden(true)
    }
}

/// Who does what of the three example tasks.
private struct AutomationPicture: View {
    let parts: AutomationParts?

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            if let parts {
                ForEach(parts.examples) { ShareBar(share: $0.share, height: Metrics.Settings.tileBar) }
            } else {
                ForEach(0..<3, id: \.self) { _ in
                    RoundedRectangle(cornerRadius: Metrics.Settings.tileBar / 2, style: .continuous)
                        .fill(Palette.line).frame(height: Metrics.Settings.tileBar)
                }
            }
        }
        .frame(maxHeight: .infinity)
        .accessibilityHidden(true)
    }
}

/// Each AI account's bar, filled by what is left: the memory's in ink, the agents' in their colour.
private struct UsagePicture: View {
    let accounts: [AccountShare]

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            if accounts.isEmpty { UsageBar(left: nil, height: Metrics.Settings.usageTileBar) }
            ForEach(accounts) { account in
                UsageBar(
                    left: account.left, color: account.jobs.contains(.memory) ? Palette.fg : Palette.ai,
                    height: Metrics.Settings.usageTileBar)
            }
        }
        .frame(maxHeight: .infinity)
        .accessibilityHidden(true)
    }
}
