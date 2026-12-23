import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// AI usage's named place: his accounts, what takes over, how hard each thinks and what each may see, as pictures.
struct AIMorePage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<InstructionsView>.self) private var instructions

    var body: some View {
        NamedPlacePage(area: .aiUsage) {
            if let view = settings.value { AIPlaceTiles(view: view) } else { ReadWait(state: settings[""]) }
        } rows: {
            if settings.value != nil {
                NamedPlaceRest(area: .aiUsage, drawn: AIPlaceTiles.drawn)
                AILimitsRow()
                ChangedByYouRow(area: .aiUsage)
            }
        }
        .task { if instructions.value == nil { await life.refreshInstructions() } }
    }
}

private struct AIPlaceTiles: View {
    /// The settings a tile draws; any other is a row under them.
    static let drawn: Set<String> = [
        SettingsMap.spendingLimit, SettingsMap.accountDefaults, AgentScopes.key, historyAI, byMeaning,
    ]
    private static let historyAI = "backfillEngine"
    private static let byMeaning = "search.semanticModel"

    let view: SettingsView
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let overview = view.aiOverview
        let backup = overview.map { BackupAI($0, choices: life.agentChoices) }
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            PlaceTileGrid {
                PlaceTile(
                    title: "AI accounts", words: overview?.accounts.map { "\($0.count) signed in" } ?? "Unknown",
                    act: { door.open(.aiSheet(.accounts)) }
                ) { AIMarks(marks: accountMarks(overview), size: Metrics.Settings.aiPlaceMark) }
                PlaceTile(
                    title: "Backup AI",
                    words: backup.map { backup in
                        backup.name.map { backup.unused == nil ? $0 : "Not used now" } ?? "Nobody"
                    } ?? "Unknown",
                    act: { door.open(.aiSheet(.backup)) }
                ) { relay(backup, overview) }
                PlaceSettingTile(key: SettingsMap.spendingLimit) { AIPlacePicture(what: .limit(isSet: $0 != .null)) }
                PlaceSettingTile(key: SettingsMap.accountDefaults, words: chosen) { _ in AIPlacePicture(what: .dots) }
                PlaceSettingTile(key: AgentScopes.key, words: projects) { value in
                    ZStack {
                        AIPlacePicture(what: .folder)
                        AIMarks(marks: scopeMarks(value, overview), size: Metrics.Settings.nameMark)
                            .padding(.top, Metrics.Spacing.s)
                    }
                }
            }
            PlaceTileGrid(title: "Memory") {
                PlaceSettingTile(key: Self.historyAI) { value in
                    HStack(spacing: Metrics.Spacing.s) {
                        AIPlacePicture(what: .months)
                        // Unset, it is the memory's own.
                        let engine = value.text ?? view.setting(SettingsMap.memoryAI)?.value.text
                        ProductMark(
                            product: KnownProduct(id: engine), name: engine ?? "AI", size: Metrics.Settings.aiPlaceMark)
                    }
                }
                PlaceSettingTile(key: Self.byMeaning) {
                    AIPlacePicture(what: .meaning(isOn: $0 != .null && $0 != .bool(false)))
                }
            }
        }
    }

    private var chosen: String? {
        guard let setting = view.setting(SettingsMap.accountDefaults), !setting.isUnavailable else { return nil }
        return AccountDefaults(setting.value).accounts.isEmpty ? "As each comes" : "Chosen by you"
    }

    private var projects: String? {
        guard let setting = view.setting(AgentScopes.key), !setting.isUnavailable else { return nil }
        let count = AgentScopes(setting.value).list(named: []).count
        return count == 0 ? "Same for all" : count == 1 ? "1 set by you" : "\(count) set by you"
    }

    private func accountMarks(_ overview: AIAccountsOverview?) -> [AIMarks.Mark] {
        (overview?.accounts ?? []).prefix(4).map {
            .init(
                id: $0.instanceId, product: overview?.product(ofAccount: $0.instanceId, named: $0.label), name: $0.label
            )
        }
    }

    /// The AIs of the first project he set.
    private func scopeMarks(_ value: SettingValue, _ overview: AIAccountsOverview?) -> [AIMarks.Mark] {
        guard let scope = AgentScopes(value).list(named: view.agentScopes ?? []).first else { return [] }
        return (scope.only ?? [scope.starts].compactMap(\.self)).prefix(3).map { id in
            let name = DataRecipient.product(ofAccount: id)
            return .init(
                id: id, product: overview?.product(ofAccount: id, named: name) ?? KnownProduct(id: id), name: name)
        }
    }

    private func relay(_ backup: BackupAI?, _ overview: AIAccountsOverview?) -> some View {
        func mark(_ account: BackupAI.Account?) -> some View {
            let name = account?.name ?? "?"
            return ProductMark(
                product: account?.id.flatMap { overview?.product(ofAccount: $0, named: name) }
                    ?? KnownProduct(appName: name), name: name, size: Metrics.Settings.aiPlaceMark)
        }
        return HStack(spacing: Metrics.Spacing.content) {
            mark(backup?.usual).opacity(Metrics.Opacity.faded)
            Glyph(.send, size: Metrics.Spacing.l).foregroundStyle(Palette.fg).rotationEffect(.degrees(90))
            if backup?.account == nil || backup?.unused != nil {
                Glyph(.pause, size: Metrics.Settings.aiPlaceMark).foregroundStyle(Palette.faint)
            } else {
                mark(backup?.account)
            }
        }
    }
}

/// Product marks side by side.
private struct AIMarks: View {
    struct Mark: Identifiable {
        let id: String
        let product: KnownProduct?
        let name: String
    }

    let marks: [Mark]
    let size: CGFloat

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            ForEach(marks) { ProductMark(product: $0.product, name: $0.name, size: size) }
        }
    }
}

/// The small pictures of Accounts and models, on one 140 by 80 box.
private struct AIPlacePicture: View {
    enum What: Equatable {
        case limit(isSet: Bool)
        case dots, folder, months
        case meaning(isOn: Bool)
    }

    let what: What

    var body: some View {
        PlacePicture { context in
            switch what {
            case .limit(let isSet): Self.limit(isSet: isSet, in: context)
            case .dots: Self.dots(in: context)
            case .folder: Self.folder(in: context)
            case .months: Self.months(in: context)
            case .meaning(let isOn): Self.meaning(isOn: isOn, in: context)
            }
        }
    }

    private static func limit(isSet: Bool, in context: GraphicsContext) {
        context.block(CGRect(x: 4, y: 30, width: 132, height: 18), radius: 9, Palette.line)
        context.block(CGRect(x: 4, y: 30, width: isSet ? 84 : 132, height: 18), radius: 9, Palette.fg)
        if isSet { context.block(CGRect(x: 86, y: 20, width: 4, height: 38), radius: 2, Palette.fg) }
    }

    private static func dots(in context: GraphicsContext) {
        for index in 0..<ThinkingDepth.dots {
            let x: CGFloat = 10 + CGFloat(index) * 9.2
            let y: CGFloat = 40 + CGFloat(sin(Double(index) * 1.1)) * 9
            let color: Color = index < 9 ? Palette.ai : Palette.frame
            context.block(CGRect(x: x - 3.6, y: y - 3.6, width: 7.2, height: 7.2), radius: 3.6, color)
        }
    }

    private static func folder(in context: GraphicsContext) {
        context.block(CGRect(x: 22, y: 13, width: 40, height: 24), radius: 7, Palette.line)
        context.block(CGRect(x: 22, y: 22, width: 95, height: 50), radius: 7, Palette.line)
    }

    /// The months behind him, the oldest faintest.
    private static func months(in context: GraphicsContext) {
        for index in 0..<11 {
            let strength = 0.15 + Double(index) * 0.08
            let left: CGFloat = 4 + CGFloat(index) * 12
            context.block(
                CGRect(x: left, y: 22, width: 9, height: 36), radius: 4, Palette.fg.opacity(strength))
        }
    }

    private static func meaning(isOn: Bool, in context: GraphicsContext) {
        context.draw(
            Text("trip").font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.fg),
            at: CGPoint(x: 4, y: 24), anchor: .leading)
        context.draw(
            Text("train ticket").font(.system(size: 15, weight: .semibold)).foregroundStyle(Palette.fg),
            at: CGPoint(x: 138, y: 57), anchor: .trailing)
        var path = Path()
        path.move(to: CGPoint(x: 40, y: 26))
        path.addCurve(
            to: CGPoint(x: 50, y: 57), control1: CGPoint(x: 70, y: 26), control2: CGPoint(x: 32, y: 57))
        let dash: [CGFloat] = isOn ? [] : [2, 7]
        context.stroke(
            path, with: .color(isOn ? Palette.ai : Palette.frame),
            style: StrokeStyle(lineWidth: 3.5, lineCap: .round, dash: dash))
    }
}

/// The way to the limits on background and agent work.
private struct AILimitsRow: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let limits = SettingsMap.limits.compactMap { settings.value?.setting($0) }
        let own = limits.count(where: \.isChanged)
        SettingsRowButton(
            title: "Limits", detail: own == 0 ? "As Life came" : "\(own) of \(limits.count) set by you"
        ) { door.openSettings(.ai(.limits)) }
        .padding(.top, Metrics.Spacing.l)
    }
}

/// The model and effort each account starts with, a card each: the deeper it thinks, the more dots.
struct AIModelsPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var failure: String?

    var body: some View {
        let setting = settings.value?.setting(SettingsMap.accountDefaults)
        SettingsPageScaffold(
            title: setting?.label ?? "Models and effort", question: "How hard should each one think?", ask: .aiUsage
        ) {
            if let setting {
                let accounts = accounts(setting)
                VStack(spacing: Metrics.Spacing.row) {
                    ForEach(accounts, id: \.id) { card($0.id, named: $0.name, setting) }
                }
                if accounts.isEmpty {
                    Text("Sign in to an AI on your computer first.").font(.titleLight)
                        .foregroundStyle(Palette.muted).fixedSize(horizontal: false, vertical: true)
                }
                DefaultLine(word: "Each account’s own", differs: setting.isChanged && !setting.isUnavailable) {
                    clear(setting)
                }
                .disabled(life.isOutOfReach)
                .padding(.top, Metrics.Spacing.l)
                SettingsFailure(text: failure)
            } else {
                ReadWait(state: settings[""])
            }
        }
    }

    /// The ones T3 lists, then any he set that it no longer does, to change or clear.
    private func accounts(_ setting: Setting) -> [(id: String, name: String)] {
        let listed = AgentMenu(choices: life.agentChoices, value: .null).accounts.compactMap(\.agent)
        let rest = AccountDefaults(setting.value).accounts.filter { id in !listed.contains { $0.instanceId == id } }
        return listed.map { (id: $0.instanceId, name: $0.account) }
            + rest.map { (id: $0, name: DataRecipient.product(ofAccount: $0)) }
    }

    private func card(_ id: String, named name: String, _ setting: Setting) -> some View {
        let choices = life.agentChoices
        let own = setting.isUnavailable ? .null : AccountDefaults(setting.value).selection(of: id)
        let words =
            setting.isUnavailable
            ? "Unknown" : AISelection(own)?.words(in: choices, withAccount: false) ?? "Default model"
        return Button {
            door.open(.aiSheet(.model(.account(id, name: name))))
        } label: {
            VStack(alignment: .leading, spacing: Metrics.Spacing.row) {
                ThinkingPicture(
                    product: settings.value?.aiOverview?.product(ofAccount: id, named: name) ?? KnownProduct(id: id),
                    name: name, depth: ThinkingDepth(own, in: choices), isSmall: true)
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(name).font(.rowTitle).foregroundStyle(Palette.fg)
                    Text(words).font(.line).foregroundStyle(Palette.muted)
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
        .buttonStyle(SpringPressStyle(pressedScale: 0.98))
    }

    private func clear(_ setting: Setting) {
        Optional(door).change(setting, to: .null) { confirmed in
            failure = nil
            Task { failure = await life.changeSetting(setting, to: .null, confirmed: confirmed).refusal }
        }
    }
}

#if DEBUG
    #Preview("Accounts and models") { AIPreview.page(.normal) { AIMorePage() } }
    #Preview("Accounts and models, dark") {
        AIPreview.page(.normal) { AIMorePage() }.preferredColorScheme(.dark)
    }
    #Preview("Accounts and models, unknown") { AIPreview.page(.unknown) { AIMorePage() } }
    #Preview("Accounts and models, not read yet") { AIPreview.page(.empty) { AIMorePage() } }
    #Preview("Models") { AIPreview.page(.long) { AIModelsPage() } }
    #Preview("Models, unknown") { AIPreview.page(.unknown) { AIModelsPage() } }
#endif
