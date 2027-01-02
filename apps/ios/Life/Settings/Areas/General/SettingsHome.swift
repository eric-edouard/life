import LifeSettingsMeta
import LifeActions
import CaptureTypes
import Incidents
import LifeNavigation
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import ServerAPI
import SwiftUI

/// Refresh independently of network reads. Only this modifier observes local Vault changes.
struct VaultStatusRefresh: ViewModifier {
    @Environment(VaultStore.self) private var vault
    @Environment(LifeStore.self) private var life
    @Environment(\.scenePhase) private var phase

    private struct Input: Equatable {
        let pairing: PairedLife?
        let revision: Int
        let hasPassword: Bool
    }

    func body(content: Content) -> some View {
        let input =
            phase == .active
            ? Input(
                pairing: life.pairedLife, revision: vault.revision, hasPassword: life.unlock.memory.hasPassword)
            : nil
        content.task(id: input) {
            if input != nil { await vault.refreshStatus() }
        }
    }
}

/// Settings' first screen: how Life is, its three things, and the four areas in pictures. What needs him leads, one card
/// in place of the title with the rest on a line under it, and marks the thing it is about.
struct SettingsHome: View {
    @Environment(LifeStore.self) private var life
    @Environment(HostUpdates.self) private var hostUpdates
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(ReadStore<IntegrationList>.self) private var integrationsRead
    @Environment(ReadStore<RegisteredAgents>.self) private var agentsRead
    @Environment(ThreadRequests.self) private var cards
    @Environment(CaptureStore.self) private var capture
    @Environment(ReportedPendantStore.self) private var reported: ReportedPendantStore?
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(Toasts.self) private var toasts
    @State private var scope = UUID()
    @State private var accounts: [AccountShare]?
    @State private var hasReadAccounts = false
    @AppStorage(SettingsReminders.key) private var reminders = SettingsReminders()
    @AppStorage(SettingsRepairs.key) private var repairs = SettingsRepairs()
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.isTopLayer) private var isTopLayer

    private var pendantPlace: ReportedPendant.Place {
        reported?.place(isConnectedHere: capture.isConnectedHere, hasKnownPendant: capture.hasKnownPendant)
            ?? (capture.hasKnownPendant ? .here : .none)
    }

    private var pendantState: PendantState {
        onboarding?.pendantState
            ?? PendantState(
                hasKnownPendant: capture.hasKnownPendant,
                hasNoPendant: ReportedPendant.isEffectiveNoPendant(
                    hasNoPendant: settingsRead.value?.phone.hasNoPendant == true, place: pendantPlace))
    }

    private var isPendantElsewhere: Bool { pendantPlace.isElsewhere }

    private var showsPendantThing: Bool { pendantState != .absent || isPendantElsewhere }

    var body: some View {
        let view = settingsRead.value
        let needs = SettingsNeeds.now(
            life: life, capture: capture, onboarding: onboarding, reminders: reminders)
        let fixes = life.isOutOfReach ? [] : SettingsAlert.unsaid(cards.fixes, by: needs.all)
        let calm = needs.isEmpty && !fixes.contains(where: \.isBrokenSetup) ? calm(view, needs) : nil
        SettingsPageScaffold(
            title: calm?.title ?? "", titleFont: .settingsState, question: calm?.line, bar: GlanceCopy.settings,
            ask: .home
        ) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                // One at a time: the next shows once this one is settled or put away.
                if let alert = needs.alerts.first {
                    VStack(spacing: Metrics.Spacing.xs) {
                        SettingsAlertCard(alert: alert).id(alert.id)
                        SettingsRestRow(alerts: Array(needs.alerts.dropFirst()), setup: needs.setup)
                    }
                    .transition(.opacity)
                } else if let setup = needs.setup {
                    SettingsSetupCard(setup: setup).transition(.opacity)
                }
                if showUpdateCard {
                    SettingsUpdateCard(updates: hostUpdates, life: life) {
                        door.openSettings(.updates, zoom: .system)
                    }
                    .transition(.opacity)
                }
                FixRows(fixes: fixes)
                phoneSetupRow
                things(view, marked: needs.marked)
                let isReading = settingsRead[""].isAwaitingFirstValue
                TileGrid {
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
                    preferences
                    if let plugins = view?.plugins, !plugins.isEmpty {
                        pluginsTile(plugins)
                    }
                    tile(
                        .privacy, sharing(view), isReading: isReading || agentsRead[""].isAwaitingFirstValue
                    ) {
                        SharingPicture(recipients: shared(view)?.recipients ?? []).frame(maxWidth: .infinity)
                    }
                    tile(.security, !showsPendantThing ? "Face, apps" : "Voice, face, apps", isReading: false) {
                        SecurityPicture(showsVoice: showsPendantThing)
                    }
                    vaultTile
                }
            }
        }
        .motion(Motion.standard, value: needs)
        // "Nothing to do now" has nothing over it: its title says the last card was put off.
        .onChange(of: calm != nil) { _, isCalm in if isCalm { toasts.withdraw(.settingsReminder) } }
        .onChange(of: isInFront) { _, isBack in if isBack { backInFront() } }
        .notesOpening(.settings)
        .task {
            async let refresh: Void = SettingsHomeRefresh.refreshOnOpen(life: life, onboarding: onboarding)
            async let shares = life.readAccountShares()
            let read = await shares
            Motion.animate {
                if let read { accounts = read }
                hasReadAccounts = true
            }
            await refresh
            forgetSolved()
        }
    }

    /// The phone's own setup, while some is left: it opens again over everything, this sheet closed.
    @ViewBuilder private var phoneSetupRow: some View {
        if PhoneServices.needsPhoneSetup, let onboarding, case let left = onboarding.walk.phoneLeft.count, left > 0 {
            SettingsRowButton(
                title: "Set up your phone", detail: SetupProgress.phoneWords(left: left),
                id: "settings.phoneSetup"
            ) {
                door.closeAll(in: door.selectedTab)
                onboarding.reopen()
            }
            .settingsCard("Set up your phone", id: "settings.phoneSetup.card")
        }
    }

    private var showUpdateCard: Bool {
        hostUpdates.hasComputerUpdateAvailable || hostUpdates.isInProgress || hostUpdates.needsRecoveryAttention
            || hostUpdates.needsPhoneUpdate
    }

    /// Nothing covers this screen, and the app is open: no page over it, no sheet but the one Settings may be itself.
    private var isInFront: Bool {
        scenePhase == .active && isTopLayer && door.settingsPath.isEmpty
            && door.modals.allSatisfy { $0.what.modalNavigation == .settings }
    }

    private func backInFront() { Task { await lookAgain() } }

    /// Back from a fix, or from the computer: what is solved leaves by itself.
    private func lookAgain() async {
        await SettingsHomeRefresh.refreshOnReturn(life: life, onboarding: onboarding)
        forgetSolved()
    }

    /// A reminder put off ends with what it was about, and a fix he opened has worked; only what is known now says so.
    private func forgetSolved() {
        SettingsHomeRefresh.forgetSolved(
            life: life, settings: settingsRead.value, integrations: integrationsRead.value,
            capture: capture, onboarding: onboarding, reminders: &reminders, repairs: &repairs)
    }

    private func calm(_ view: SettingsView?, _ needs: SettingsNeeds) -> (title: String, line: String?) {
        needs.calm(
            unknowns: view?.unknowns(integrationsRead.value),
            isReading: settingsRead[""].isAwaitingFirstValue || integrationsRead[""].isAwaitingFirstValue)
    }

    private func things(_ view: SettingsView?, marked: SettingsArea?) -> some View {
        VStack(spacing: Metrics.Spacing.m) {
            HStack(alignment: .bottom, spacing: Metrics.Spacing.row) {
                if showsPendantThing {
                    thing(.pendant, needsHim: marked == .pendant) {
                        PendantPicture(light: light(view)).frame(height: Metrics.Settings.pendant)
                    }
                }
                thing(.phone, needsHim: marked == .phone) {
                    HandsetPicture().frame(height: Metrics.Settings.handset)
                }
                thing(.computer, needsHim: marked == .computer) {
                    LaptopPicture(screen: life.isOutOfReach ? .dark : .life)
                        .frame(width: Metrics.Settings.laptop)
                }
            }
            .frame(maxWidth: .infinity)
            if !showsPendantThing {
                SettingsRowButton(
                    title: "Pair a pendant", id: "settings.addPendant",
                    zooming: { door.open(.pendant(.pair), zoom: .from($0)) }
                )
            }
        }
    }

    private func thing<Picture: View>(
        _ area: SettingsArea, needsHim: Bool, @ViewBuilder picture: () -> Picture
    ) -> some View {
        let id = zoomID(scope, area.rawValue)
        return Button {
            door.openSettings(.area(area), zoom: .from(id))
        } label: {
            VStack(spacing: Metrics.Spacing.row) {
                picture().overlay(alignment: .topTrailing) {
                    if needsHim {
                        SettingsAlertMark(size: Metrics.Settings.alertBadge)
                            .offset(x: Metrics.Spacing.s, y: -Metrics.Spacing.s).transition(.opacity)
                    }
                }
                Text(area.title).font(.lineStrong).foregroundStyle(Palette.fg)
                    .lineLimit(2).minimumScaleFactor(0.6)
            }
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.96))
        .pageZoomSource(id)
        .frame(maxWidth: .infinity, alignment: .bottom)
        .accessibilityLabel(needsHim ? "\(area.title), needs you" : area.title)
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
            door.openSettings(.area(area), zoom: .from(id))
        } label: {
            face(area.title, words, picture: picture)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .pageZoomSource(id)
        .accessibilityLabel([area.title, words, spoken].compactMap(\.self).joined(separator: ", "))
        .accessibilityIdentifier(AID.settingsArea(area.rawValue))
    }

    /// Preferences, in the grid: how Life replies.
    private var preferences: some View {
        let id = zoomID(scope, "preferences")
        return Button {
            door.openSettings(.preferences, zoom: .from(id))
        } label: {
            face("Preferences", "How Life replies") { RepliesPicture() }
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .pageZoomSource(id)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(AID.settingsPreferences)
    }

    /// Your Vault, in the grid: fixed subtitle, no count or read on Settings home.
    private var vaultTile: some View {
        let id = zoomID(scope, "vault")
        return Button {
            door.openSettings(.vault, zoom: .from(id))
        } label: {
            face("Your Vault", "Logins and cards") { VaultTilePicture() }
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .pageZoomSource(id)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(AID.vault)
    }

    /// Plugins, in the grid: shown only when at least one plugin is installed.
    private func pluginsTile(_ plugins: [SettingsView.PluginSummary]) -> some View {
        let id = zoomID(scope, "plugins")
        let words = plugins.count == 1 ? plugins[0].name : "\(plugins.count) installed"
        return Button {
            door.openSettings(.plugins, zoom: .from(id))
        } label: {
            face("Plugins", words) {
                HStack(spacing: Metrics.Spacing.s) {
                    ForEach(plugins.prefix(3)) { plugin in
                        ProductTile(
                            product: nil, name: plugin.name, size: Metrics.Settings.rowTile,
                            isOn: plugin.isEnabled && !plugin.isPendingApproval, appearance: plugin.appearance)
                    }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .accessibilityHidden(true)
            }
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .pageZoomSource(id)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(AID.settingsPlugins)
    }

    /// A card of Settings home: its picture, what it is and how it stands.
    private func face<Picture: View>(
        _ title: String, _ words: String?, @ViewBuilder picture: () -> Picture
    ) -> some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            picture().frame(height: Metrics.Settings.tilePicture)
            Spacer(minLength: Metrics.Spacing.s)
            Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
            Text(words ?? " ").font(.line).foregroundStyle(Palette.muted)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, minHeight: Metrics.Settings.tile - Metrics.Spacing.l * 2, alignment: .leading)
        .padding(Metrics.Spacing.l)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
        .contentShape(.rect)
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

    /// Everyone on Privacy's map, and what couldn't be read of them; nil until it is read.
    private func shared(_ view: SettingsView?) -> (recipients: [DataRecipient], unknown: [String])? {
        guard let view, let agents = agentsRead.value else { return nil }
        return DataRecipient.all(in: view, overview: view.aiOverview, agents: agents)
    }

    /// Them counted; a count Life can't be sure of is not given.
    private func sharing(_ view: SettingsView?) -> String? {
        guard let shared = shared(view) else { return nil }
        guard shared.unknown.isEmpty else { return "Partly unknown" }
        return shared.recipients.count == 1 ? "1 service gets data" : "\(shared.recipients.count) services get data"
    }
}

/// Shared open/return refresh and reminder-clearing logic used by both Phone's `SettingsHome` and Mac's `MacSettingsShell`.
@MainActor enum SettingsHomeRefresh {
    static func refreshOnOpen(life: LifeStore, onboarding: OnboardingStore?) async {
        async let settings: Void = life.refreshSettings()
        async let integrations: Void = life.refreshIntegrations()
        async let agents: Void = life.refreshRegisteredAgents()
        await onboarding?.permissions.refresh()
        _ = await (settings, integrations, agents)
    }

    static func refreshOnReturn(life: LifeStore, onboarding: OnboardingStore?) async {
        async let settings: Void = life.refreshSettings()
        async let integrations: Void = life.refreshIntegrations()
        await onboarding?.permissions.refresh()
        _ = await (settings, integrations)
    }

    static func forgetSolved(
        life: LifeStore,
        settings: SettingsView?,
        integrations: IntegrationList?,
        capture: CaptureStore,
        onboarding: OnboardingStore?,
        reminders: inout SettingsReminders,
        repairs: inout SettingsRepairs
    ) {
        let needs = SettingsNeeds.now(
            life: life, capture: capture, onboarding: onboarding, reminders: SettingsReminders())
        let isPendantHere = if case .ready = capture.status.connection { true } else { false }
        let now = SolvedNow(
            isOffline: life.isOffline, isOutOfReach: life.isOutOfReach, isUnknownPhone: life.isUnknownPhone,
            view: settings,
            integrations: integrations,
            setup: SetupProgress.now(
                in: settings, phone: onboarding?.setupFacts ?? [:], alerts: needs.alerts),
            hasPendantRoom: isPendantHere && capture.status.storage != nil && !capture.isPendantFull)
        reminders.forgetSolved(now.isSolved)
        repairs.settle(now: .now, now.standing)
    }
}

extension SettingsNeeds {
    /// What needs him from everything the phone holds now.
    @MainActor static func now(
        life: LifeStore, capture: CaptureStore, onboarding: OnboardingStore?, reminders: SettingsReminders
    ) -> SettingsNeeds {
        let (view, integrations) = (life.settings.value, life.integrations.value)
        let alerts = SettingsAlert.inOrder(
            isOutOfReach: life.isOutOfReach && !life.hostUpdates.isUpdatingComputer,
            isOffline: life.isOffline, isUnknownPhone: life.isUnknownPhone, view: view, integrations: integrations,
            isPendantFull: capture.isPendantFull, isLeftTyped: life.unlock.memory.isLeftTyped, now: .now)
        // Out of reach, its steps can't be finished nor known.
        let setup =
            life.isOutOfReach ? nil : SetupProgress.now(in: view, phone: onboarding?.setupFacts ?? [:], alerts: alerts)
        return SettingsNeeds(all: alerts, setup: setup, reminders: reminders, now: .now)
    }
}

extension CaptureStore {
    /// Known only of a pendant connected now.
    var isPendantFull: Bool {
        if case .unavailable = availability { return false }
        return hasFullStorageWhileConnected
    }
}

/// The areas' tiles, two beside each other on every screen.
private struct TileGrid<Tiles: View>: View {
    @ViewBuilder let tiles: Tiles
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        LazyVGrid(
            columns: Array(
                repeating: GridItem(.flexible(), spacing: Metrics.Spacing.row),
                count: size.isAccessibilitySize ? 1 : 2),
            spacing: Metrics.Spacing.row
        ) { tiles }
    }
}

/// Three made-up notifications, those the level lets through lit.
private struct InterruptionsPicture: View {
    let level: InterruptionLevel?

    private static let examples = ["Dentist needs a yes", "Nadia answered", "A parcel arrives"]

    var body: some View {
        let lit = level?.openness ?? 0
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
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

/// One real small task, and what is left for him to do (the owner, 25 Dec 2026).
private struct AutomationPicture: View {
    let parts: AutomationParts?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text("Buy milk").font(.metaStrong).foregroundStyle(Palette.fg).accessibleLineLimit()
            HStack(spacing: Metrics.Spacing.xs) {
                if let parts {
                    if parts.addsTodosByItself {
                        Text("Life added it").font(.meta).foregroundStyle(Palette.muted).accessibleLineLimit()
                            .minimumScaleFactor(0.8)
                        Spacer(minLength: Metrics.Spacing.xs)
                        Glyph(.tick, size: 14).foregroundStyle(Palette.fg)
                    } else if parts.startsByItself {
                        Text("Add it?").font(.meta).foregroundStyle(Palette.muted).accessibleLineLimit()
                            .minimumScaleFactor(0.8)
                        Spacer(minLength: Metrics.Spacing.xs)
                        Text("Add").font(.metaStrong).foregroundStyle(Palette.bg)
                            .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, 3)
                            .background(Palette.fg, in: .capsule)
                    } else {
                        Text("You add it").font(.meta).foregroundStyle(Palette.muted).accessibleLineLimit()
                            .minimumScaleFactor(0.8)
                    }
                } else {
                    Text(" ").font(.meta)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, Metrics.Spacing.s).padding(.vertical, Metrics.Spacing.s)
        .background(Palette.wash, in: .rect(cornerRadius: Metrics.Radius.block))
        .frame(maxHeight: .infinity)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .accessibilityHidden(true)
    }
}

/// Security's marks: voice (when a pendant is used), face, apps.
private struct SecurityPicture: View {
    @Environment(VaultStore.self) private var vault
    var showsVoice = true

    var body: some View {
        HStack(spacing: Metrics.Spacing.l) {
            if showsVoice { Glyph(.wave, size: 24) }
            Glyph(vault.status?.biometry.sensor == .touch ? .touchID : .faceID, size: 24)
            Glyph(.apps, size: 24)
        }
        .foregroundStyle(Palette.fg)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityHidden(true)
    }
}

/// Your Vault's tile picture: three locked plates (key, key, card) centred in the tile box.
private struct VaultTilePicture: View {
    private static let plateHeight: CGFloat = 22
    private static let plates: [(Glyph.Mark, CGFloat)] = [
        (.key, 52),
        (.key, 36),
        (.card, 60),
    ]

    var body: some View {
        VStack(spacing: 5) {
            ForEach(Array(Self.plates.enumerated()), id: \.offset) { _, plate in
                HStack(spacing: 7) {
                    Glyph(plate.0, size: 13).foregroundStyle(Palette.fg)
                    Capsule().fill(Palette.frame).frame(width: plate.1, height: Metrics.Spacing.xs)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 7)
                .frame(width: 112, height: Self.plateHeight)
                .background(Palette.tint, in: .rect(cornerRadius: 7, style: .continuous))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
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
                    height: Metrics.Settings.usageTileBar, pace: account.pace(now: .now))
            }
        }
        .frame(maxHeight: .infinity)
        .accessibilityHidden(true)
    }
}
