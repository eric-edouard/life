import LifeMessaging
import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Alerts and wording: how Life's notifications read, and what makes them come.
struct AlertsAndWordingTiles: View {
    private static let deadlines = "preferences.cardDeadlineMarginHours"
    private static let mail = "mail"
    static let drawn = Set([SettingsMap.notificationWording, deadlines, mail] + SettingsMap.pendantAlerts)

    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        let alerts = SettingsMap.pendantAlerts.compactMap { view?.setting($0) }
            .filter { isVisibleSetting($0, view: view) }
        PlaceTileGrid {
            PlaceSettingTile(
                key: SettingsMap.notificationWording,
                words: view?.setting(SettingsMap.notificationWording)?.isChanged == true
                    ? "Changed by you" : "As they come"
            ) { _ in PlacePicture { Self.wording(in: $0) } }
            if !alerts.isEmpty {
                PlaceTile(
                    title: "Pendant alerts", words: Self.words(alerts),
                    zooming: {
                        door.open(
                            .settingDetail(SettingDetail(title: "Pendant alerts", keys: alerts.map(\.key))),
                            zoom: .from($0))
                    }
                ) {
                    let low = alerts.first { $0.key == SettingsMap.pendantAlerts[0] }?.value.number ?? 0
                    PlacePicture { Self.battery(low, in: $0) }
                        .placeGlyph(.bell, at: CGPoint(x: 88, y: 41), size: 24)
                }
                .accessibilityIdentifier(AID.settingsRow(SettingsMap.pendantAlerts.joined(separator: "+")))
            }
            PlaceSettingTile(key: Self.deadlines) { value in
                PlacePicture { Self.margin(value.number ?? 0, in: $0) }
            }
            PlaceSettingTile(
                key: Self.mail, words: view?.setting(Self.mail)?.value == .null ? "On your computer only" : "By mail"
            ) { value in
                PlacePicture { _ in /* its glyph alone */ }
                    .placeGlyph(.mail, at: CGPoint(x: 70, y: 40), size: 64, isLit: value != .null)
            }
        }
    }

    private static func words(_ alerts: [Setting]) -> String {
        guard !alerts.contains(where: \.isUnavailable) else { return "Unknown" }
        let on = alerts.count { ($0.value.number ?? 0) > 0 }
        return on == 0 ? "Off" : "\(on) of \(alerts.count) on"
    }

    /// Two notifications.
    private static func wording(in context: GraphicsContext) {
        for (top, length) in [(14, 66), (44, 42)] as [(CGFloat, CGFloat)] {
            context.block(CGRect(x: 6, y: top, width: 128, height: 24), radius: 9, Palette.line)
            context.block(CGRect(x: 12, y: top + 6, width: 12, height: 12), radius: 4, Palette.fg)
            context.block(CGRect(x: 30, y: top + 9, width: length, height: 6), radius: 3, Palette.fg)
        }
    }

    /// As empty as it is when the alert comes.
    private static func battery(_ percent: Int, in context: GraphicsContext) {
        context.block(CGRect(x: 20, y: 24, width: 86, height: 34), radius: 9, Palette.line)
        context.block(CGRect(x: 108, y: 34, width: 5, height: 14), radius: 2.5, Palette.line)
        let left: CGFloat = max(6, 76 * CGFloat(percent) / 100)
        context.block(CGRect(x: 25, y: 29, width: left, height: 24), radius: 5, Palette.flag)
    }

    /// The hours before a deadline when nothing is held back, of two days.
    private static func margin(_ hours: Int, in context: GraphicsContext) {
        let width: CGFloat = max(16, 132 * CGFloat(min(48, max(0, hours))) / 48)
        context.block(CGRect(x: 4, y: 34, width: 132, height: 14), radius: 7, Palette.frame)
        context.block(CGRect(x: 136 - width, y: 34, width: width, height: 14), radius: 7, Palette.fg)
        // The deadline's flag.
        context.line([CGPoint(x: 126, y: 28), CGPoint(x: 126, y: 6)], width: 3, Palette.fg)
        context.line(
            [CGPoint(x: 126, y: 7), CGPoint(x: 112, y: 11), CGPoint(x: 126, y: 16)], width: 3, Palette.fg)
    }
}

/// Agents and apps: who works for him, how far, then the apps Life uses.
struct AgentsAndAppsTiles: View {
    private static let calendars = ["appointmentsCalendar", "pastCalendar"]
    private static let payments = ["payments.payWith", "payments.backend"]
    private static let reminder = "preferences.calendarReminderMinutes"
    private static let todoList = "todoList"
    private static let works = "agentService"
    private static let onlyWhenAsked = "agentService.requestedWorkSince"
    private static let draftReplies = "messaging.agentReplies"
    private static let addsTodos = "autoAdd"
    static let drawn = Set([works, onlyWhenAsked, draftReplies, addsTodos, todoList, reminder] + calendars + payments)

    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<RegisteredAgents>.self) private var agentsRead
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        PlaceTileGrid {
            PlaceTile(title: "Agents", words: agents, zooming: { door.openSettings(.agents, zoom: .from($0)) }) {
                AgentMarks(on: products)
            }
            .accessibilityIdentifier(AID.settingsSection("agents"))
            PlaceSettingTile(key: Self.works) { value in
                PlacePicture { Self.share(isOn: value.isOn, in: $0) }
            }
            PlaceSettingTile(key: Self.onlyWhenAsked) { value in
                PlacePicture { Self.asked(isOnly: value.isOn, in: $0) }
            }
            PlaceSettingTile(key: Self.draftReplies) { value in
                PlacePicture { Self.drafts(isOn: value.isOn, in: $0) }
            }
            PlaceSettingTile(key: Self.addsTodos) { value in
                PlacePicture { Self.todos(isOn: value.isOn, in: $0) }
            }
        }
        PlaceTileGrid(title: "Default apps") {
            PlaceSettingTile(key: Self.todoList, words: todoApp(view)?.name ?? "Not chosen yet") { _ in
                AppMarks(apps: todoApp(view).map { [$0] } ?? [])
            }
            several("Calendars", Self.calendars, words: calendar(view)) {
                PlacePicture { Self.calendarPage(in: $0) }
            }
            PlaceSettingTile(key: Self.reminder, title: "Reminder") { value in
                let minutes = value.number ?? 0
                PlacePicture { Self.wait(minutes, in: $0) }
                    .placeGlyph(.bell, at: CGPoint(x: Self.start(minutes), y: 27), size: 26, isLit: minutes > 0)
            }
            let apps = paymentApps(view)
            several(
                "Payment apps", Self.payments,
                words: apps.isEmpty ? "Not chosen yet" : apps.map(\.name).joined(separator: ", ")
            ) { AppMarks(apps: apps) }
        }
    }

    /// Settings read as one, or nothing while Life sends none of them.
    @ViewBuilder private func several<Picture: View>(
        _ title: String, _ keys: [String], words: String, @ViewBuilder picture: () -> Picture
    ) -> some View {
        let known = keys.compactMap { settings.value?.setting($0) }
        if !known.isEmpty {
            PlaceTile(
                title: title, words: known.allSatisfy(\.isUnavailable) ? "Unknown" : words,
                zooming: {
                    door.open(.settingDetail(SettingDetail(title: title, keys: known.map(\.key))), zoom: .from($0))
                },
                picture: picture
            )
            .accessibilityIdentifier(AID.settingsRow(keys.joined(separator: "+")))
        }
    }

    private var agents: String {
        guard let read = agentsRead.value else { return agentsRead[""].isAwaitingFirstValue ? " " : "Unknown" }
        let count = read.agents.count { !$0.isOver }
        return count == 0 ? "None yet" : count == 1 ? "1 agent" : "\(count) agents"
    }

    /// The AI each of the first three runs on.
    private var products: [AppMarks.App] {
        guard let read = agentsRead.value else { return [] }
        return read.agents.filter { !$0.isOver }.prefix(3).map {
            AppMarks.App(
                name: read.choices.label(of: $0.runtime),
                product: KnownProduct(
                    runtime: $0.runtime, choices: read.choices, overview: settings.value?.aiOverview),
                isWorking: AgentLine.isWorking($0))
        }
    }

    private func todoApp(_ view: SettingsView?) -> AppMarks.App? {
        switch view?.setting(Self.todoList)?.value.part("backend")?.text {
        case "google": AppMarks.App(name: "Google Tasks", product: .google)
        case "reminders": AppMarks.App(name: "Apple Reminders", product: .apple)
        default: nil
        }
    }

    private func calendar(_ view: SettingsView?) -> String {
        view?.setting(Self.calendars[0])?.value.part("calendar")?.text ?? "Not chosen yet"
    }

    /// Each app once, however many currencies it pays in.
    private func paymentApps(_ view: SettingsView?) -> [AppMarks.App] {
        var seen: Set<String> = []
        return (view?.setting(Self.payments[0])?.value.items ?? [])
            .compactMap { $0.part("app")?.part("name")?.text }
            .filter { seen.insert($0).inserted }
            .map { AppMarks.App(name: $0, product: KnownProduct(appName: $0)) }
    }

    /// Life's part of the work, and his.
    private static func share(isOn: Bool, in context: GraphicsContext) {
        let life: CGFloat = isOn ? 82 : 0
        if isOn { context.block(CGRect(x: 4, y: 30, width: life, height: 20), radius: 10, Palette.ai) }
        let from: CGFloat = isOn ? life + 8 : 4
        context.block(CGRect(x: from, y: 30, width: 136 - from, height: 20), radius: 10, Palette.fg)
    }

    /// What he asked, then what Life does: that alone, or more it found by itself.
    private static func asked(isOnly: Bool, in context: GraphicsContext) {
        context.block(CGRect(x: 4, y: 18, width: 62, height: 24), radius: 12, Palette.fg)
        if !isOnly { context.block(CGRect(x: 74, y: 18, width: 62, height: 20), radius: 10, Palette.ai) }
        context.block(CGRect(x: 74, y: 44, width: 62, height: 20), radius: 10, Palette.ai)
    }

    private static func drafts(isOn: Bool, in context: GraphicsContext) {
        context.block(CGRect(x: 4, y: 8, width: 70, height: 24), radius: 12, Palette.line)
        context.block(CGRect(x: 50, y: 42, width: 86, height: 28), radius: 14, isOn ? Palette.ai : Palette.line)
        guard isOn else { return }
        context.block(CGRect(x: 62, y: 51, width: 46, height: 4), radius: 2, Palette.on)
        context.block(CGRect(x: 62, y: 59, width: 30, height: 4), radius: 2, Palette.on)
    }

    /// Two of his, and the one Life adds.
    private static func todos(isOn: Bool, in context: GraphicsContext) {
        for (index, length) in ([80, 58, 70] as [CGFloat]).enumerated() {
            let middle: CGFloat = 16 + CGFloat(index) * 24
            let isLifes = index == 2
            let ring = Path(ellipseIn: CGRect(x: 15, y: middle - 7, width: 14, height: 14))
            let color: Color = !isLifes ? Palette.fg : isOn ? Palette.ai : Palette.faint
            let dash: [CGFloat] = isLifes && !isOn ? [3, 4] : []
            context.stroke(ring, with: .color(color), style: StrokeStyle(lineWidth: 3, dash: dash))
            let line: Color = !isLifes ? Palette.fg : isOn ? Palette.ai : Palette.line
            context.block(CGRect(x: 40, y: middle - 4, width: length, height: 8), radius: 4, line)
        }
    }

    private static func calendarPage(in context: GraphicsContext) {
        context.block(CGRect(x: 38, y: 8, width: 64, height: 64), radius: 12, Palette.paper)
        let head = UnevenRoundedRectangle(topLeadingRadius: 12, topTrailingRadius: 12, style: .continuous)
        context.fill(head.path(in: CGRect(x: 38, y: 8, width: 64, height: 18)), with: .color(Palette.flag))
        for index in 0..<8 {
            let left: CGFloat = 46 + CGFloat(index % 4) * 13
            let top: CGFloat = 36 + CGFloat(index / 4) * 15
            let color: Color = index == 5 ? Palette.fg : Palette.line
            context.block(CGRect(x: left, y: top, width: 8, height: 8), radius: 3, color)
        }
    }

    /// Where the reminder rings, on the hour before.
    private static func start(_ minutes: Int) -> CGFloat {
        minutes > 0 ? max(13, 136 - CGFloat(min(minutes, 60)) * 2.1) : 70
    }

    private static func wait(_ minutes: Int, in context: GraphicsContext) {
        context.block(CGRect(x: 4, y: 48, width: 132, height: 10), radius: 5, Palette.frame)
        guard minutes > 0 else { return }
        let from: CGFloat = 136 - CGFloat(min(minutes, 60)) * 2.1
        context.block(CGRect(x: from, y: 48, width: 136 - from, height: 10), radius: 5, Palette.fg)
    }
}

/// People and services: what others see of him, his logins, and who hears of Life itself.
struct PeopleAndServicesTiles: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(MessagingStore.self) private var messaging
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let networks = networksOn
        let reports = reportsOn
        let logins = life.savedLogins.list().count + (life.macPassword.isKeptAny ? 1 : 0)
        PlaceTileGrid {
            PlaceTile(
                title: "Read receipts and typing", words: Self.receipts(networks),
                zooming: { door.openSettings(.privacy(.receipts), zoom: .from($0)) }
            ) { PlacePicture { Self.ticks(isOn: networks?.isEmpty == false, in: $0) } }
            .accessibilityIdentifier(AID.settingsSection("privacy.receipts"))
            PlaceTile(
                title: "Saved logins", words: logins == 0 ? "None" : logins == 1 ? "1 login" : "\(logins) logins",
                zooming: { door.openSettings(.vault, zoom: .from($0)) }
            ) { PlacePicture { Self.key(in: $0) } }
            .accessibilityIdentifier(AID.vault)
            PlaceTile(
                title: "Usage and diagnostics", words: Self.reports(reports),
                zooming: { door.openSettings(.privacy(.diagnostics), zoom: .from($0)) }
            ) {
                PlacePicture { Self.pulse(isOn: (reports ?? 0) > 0, in: $0) }
                    .placeGlyph(.life, at: CGPoint(x: 124, y: 42), size: 28, isLit: (reports ?? 0) > 0)
            }
            .accessibilityIdentifier(AID.settingsSection("privacy.diagnostics"))
            PlaceTile(
                title: "Other services", words: "Connection, updates, downloads",
                zooming: { door.open(.privacySheet(.otherServices), zoom: .from($0)) }
            ) {
                // The two whose servers Life itself asks for updates.
                AppMarks(apps: [.init(name: "GitHub", product: .github), .init(name: "Apple", product: .apple)])
            }
        }
        .task { await messaging.list.refresh() }
    }

    /// The apps that take one of his signals now; nil: not read.
    private var networksOn: [String]? {
        let list = messaging.list
        return list.read.value?.networkReach.filter { network in
            ChatSignal.allCases.contains { network.takes[$0] && list.isOn($0, in: network) }
        }.map(\.label)
    }

    /// How many reports are sent; nil: one couldn't be read.
    private var reportsOn: Int? {
        let known = DataRecipient.reportKeys.compactMap { settings.value?.setting($0) }.filter { !$0.isUnavailable }
        return known.count == DataRecipient.reportKeys.count ? known.count { $0.value.isOn } : nil
    }

    private static func receipts(_ networks: [String]?) -> String {
        guard let networks else { return "Unknown" }
        return networks.isEmpty
            ? "Off" : networks.count == 1 ? "On in \(networks[0])" : "On in \(networks.count) apps"
    }

    private static func reports(_ on: Int?) -> String {
        guard let on else { return "Unknown" }
        let all = DataRecipient.reportKeys.count
        return on == 0 ? "Off" : on == all ? "On" : "\(on) of \(all) on"
    }

    /// A message of his, and its two ticks.
    private static func ticks(isOn: Bool, in context: GraphicsContext) {
        context.block(CGRect(x: 20, y: 14, width: 100, height: 34), radius: 17, Palette.line)
        let color: Color = isOn ? Palette.ai : Palette.faint
        context.line([CGPoint(x: 77, y: 68), CGPoint(x: 83, y: 74), CGPoint(x: 93, y: 61)], width: 3, color)
        context.line([CGPoint(x: 92, y: 74), CGPoint(x: 103, y: 61)], width: 3, color)
    }

    private static func key(in context: GraphicsContext) {
        let ring = Path(ellipseIn: CGRect(x: 36, y: 27, width: 26, height: 26))
        context.stroke(ring, with: .color(Palette.fg), style: StrokeStyle(lineWidth: 6))
        context.line([CGPoint(x: 64, y: 40), CGPoint(x: 104, y: 40), CGPoint(x: 104, y: 52)], width: 6, Palette.fg)
        context.line([CGPoint(x: 90, y: 40), CGPoint(x: 90, y: 49)], width: 6, Palette.fg)
    }

    private static func pulse(isOn: Bool, in context: GraphicsContext) {
        context.line(
            [
                CGPoint(x: 6, y: 44), CGPoint(x: 32, y: 44), CGPoint(x: 41, y: 20), CGPoint(x: 56, y: 62),
                CGPoint(x: 68, y: 32), CGPoint(x: 75, y: 44), CGPoint(x: 97, y: 44),
            ], width: 4, isOn ? Palette.fg : Palette.faint)
    }
}

extension View {
    /// `mark` over a place's picture, its middle at `point` of the picture's own box.
    fileprivate func placeGlyph(
        _ mark: Glyph.Mark, at point: CGPoint, size: CGFloat, isLit: Bool = true
    ) -> some View {
        overlay {
            GeometryReader { space in
                let scale: CGFloat = space.size.width / PlacePicture.box.width
                Glyph(mark, size: size * scale).foregroundStyle(isLit ? Palette.fg : Palette.faint)
                    .position(x: point.x * scale, y: point.y * scale)
            }
        }
    }
}

/// Up to three apps by their marks; an empty place when none is chosen.
private struct AppMarks: View {
    struct App: Hashable {
        let name: String
        let product: KnownProduct?
        /// An agent at work: its mark is ringed.
        var isWorking = false
    }

    let apps: [App]

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            if apps.isEmpty { EmptyMark() }
            ForEach(apps.prefix(3), id: \.self) {
                ProductMark(product: $0.product, name: $0.name, size: Metrics.Settings.placeMark)
            }
        }
    }
}

/// The AI each agent runs on, ringed while it is at work.
private struct AgentMarks: View {
    let on: [AppMarks.App]

    var body: some View {
        HStack(spacing: Metrics.Spacing.xs) {
            if on.isEmpty { EmptyMark() }
            ForEach(Array(on.enumerated()), id: \.offset) { _, app in
                ProductTile(product: app.product, name: app.name, size: Metrics.Settings.placeMark, isRound: true)
                    .overlay {
                        Circle().stroke(
                            app.isWorking ? Palette.ai : Palette.line, lineWidth: Metrics.Settings.placeRing)
                    }
            }
        }
    }
}

private struct EmptyMark: View {
    var body: some View {
        Circle()
            .stroke(
                Palette.faint, style: StrokeStyle(lineWidth: Metrics.Settings.placeRing, lineCap: .round, dash: [5, 6])
            )
            .frame(width: Metrics.Settings.placeMark, height: Metrics.Settings.placeMark)
    }
}

extension SettingValue {
    /// One part of a record; nil when it has none.
    fileprivate func part(_ key: String) -> SettingValue? {
        if case .record(let parts) = self { parts[key] } else { nil }
    }
}
