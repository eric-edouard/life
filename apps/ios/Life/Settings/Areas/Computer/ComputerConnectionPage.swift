import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// How this phone reaches the computer: two lines (Memory and Recordings), what to press if one fails, then its
/// settings and full details.
struct ComputerConnectionPage: View {
    fileprivate enum LineHealth: Equatable { case up, checking, down, notPaired }

    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(SyncStore.self) private var sync
    @Environment(OutsideThreadDoor.self) private var door
    @State private var isChecking = false

    private var memoryHealth: LineHealth {
        if life.pairedOrigin == nil || life.link == .notPaired { return .notPaired }
        if isChecking || life.link == .checking { return .checking }
        return life.link == .works && !life.isOutOfReach ? .up : .down
    }

    private var recordingsHealth: LineHealth {
        if sync.server == nil || sync.link == .notPaired { return .notPaired }
        if isChecking || sync.link == .checking { return .checking }
        return sync.link == .works ? .up : .down
    }

    private var hasFailure: Bool {
        memoryHealth == .down || memoryHealth == .notPaired || recordingsHealth == .down
            || recordingsHealth == .notPaired
    }

    private var subtitle: String {
        if memoryHealth == .up && recordingsHealth == .up {
            return "This \(DestinationCopy.device) reaches your computer"
        }
        if !hasFailure && (memoryHealth == .checking || recordingsHealth == .checking) {
            return "Checking connection…"
        }
        if memoryHealth != .up && recordingsHealth != .up { return "Not connected" }
        return "One part doesn’t answer"
    }

    private var failureNote: String? {
        guard hasFailure else { return nil }
        if memoryHealth == .up && recordingsHealth != .up {
            return ConnectionCheck.reason(.server, sync.outcome)
                ?? "New recordings wait safely on this \(DestinationCopy.device)."
        }
        return ConnectionCheck.reason(.life, life.outcome) ?? "Life can’t reach your computer right now."
    }

    var body: some View {
        let view = settings.value
        let shape = view?.hostComputer?.computerShape ?? .laptop
        SettingsPageScaffold(title: "Connection", question: subtitle, ask: .computer) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                RemindAgain(ids: ["outOfReach", "offline"], about: "When it can’t be reached")
                ConnectionLinesPicture(
                    memory: memoryHealth, recordings: recordingsHealth, shape: shape
                )
                .padding(.top, Metrics.Spacing.s)
                HStack(spacing: Metrics.Spacing.l) {
                    lineStatus(title: "Memory", health: memoryHealth)
                    lineStatus(title: "Voice service", health: recordingsHealth)
                }
                if hasFailure {
                    if let failureNote {
                        Text(failureNote).font(.titleLight).foregroundStyle(Palette.muted)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Button(PhoneCopy.tryAgain) { retryTapped() }
                        .buttonStyle(.pill(.filled, isBusy: isChecking))
                        .accessibilityIdentifier("connection.check")
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    if let remote = view?.setting("connector.origin") {
                        SettingsRowButton(
                            title: "Away from home", detail: remote.now, id: AID.settingsRow(remote.key),
                            zooming: { door.openSetting(remote, zoom: .from($0)) }
                        )
                    }
                    if let connector = view?.setting("connector") {
                        SettingsLiveSwitch(
                            setting: connector, title: "Other apps can connect",
                            detail: "Off also disconnects this \(DestinationCopy.device)")
                    }
                    if let view {
                        let apps = ConnectedAppsPage.grouped(view.pairedApps).count
                        SettingsRowButton(
                            title: "Connected apps",
                            detail: apps == 0 ? "None" : apps == 1 ? "1 app" : "\(apps) apps",
                            id: AID.settingsSection("privacy.connectedApps"),
                            zooming: { door.openSettings(.privacy(.connectedApps), zoom: .from($0)) }
                        )
                    }
                    ActivityConfirmationRow()
                    SettingsRowButton(
                        title: GlanceCopy.pairAgain, zooming: { door.openSettings(.phone(.pair), zoom: .from($0)) }
                    )
                    SettingsRowButton(
                        title: "Details", detail: "Addresses, checks, forget",
                        zooming: { door.openSettings(.connectionDetails, zoom: .from($0)) }
                    )
                }
            }
        }
        .notesOpening(.connection)
        .task { await life.refreshSettings() }
    }

    private func retryTapped() { Task { await retry() } }

    private func lineStatus(title: String, health: LineHealth) -> some View {
        let detail: String =
            switch health {
            case .up: "Connected"
            case .checking: "Checking…"
            case .down: "No answer"
            case .notPaired: "Not paired"
            }
        let color: Color =
            switch health {
            case .up: Palette.ok
            case .checking: Palette.muted
            case .down, .notPaired: Palette.flag
            }
        return VStack(spacing: Metrics.Spacing.optical) {
            Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
            Text(detail).font(health == .up || health == .checking ? .line : .lineStrong).foregroundStyle(color)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    private func retry() async {
        isChecking = true
        if memoryHealth != .up { await life.refreshItems() }
        if recordingsHealth != .up { await sync.checkNow() }
        isChecking = false
    }
}

/// Two lines between this iPhone and the computer: Memory on top, Recordings underneath.
private struct ConnectionLinesPicture: View {
    let memory: ComputerConnectionPage.LineHealth
    let recordings: ComputerConnectionPage.LineHealth
    let shape: ComputerShape

    private static let box = CGSize(width: 306, height: 124)

    var body: some View {
        Canvas { context, size in
            let scale = min(size.width / Self.box.width, size.height / Self.box.height)
            context.translateBy(
                x: (size.width - Self.box.width * scale) / 2, y: (size.height - Self.box.height * scale) / 2)
            context.scaleBy(x: scale, y: scale)
            context.block(CGRect(x: 8, y: 14, width: 52, height: 96), radius: 12, Palette.frame)
            context.block(CGRect(x: 13, y: 19, width: 42, height: 86), radius: 7.5, Palette.paper)
            context.laptop(in: CGRect(x: 186, y: 22, width: 120, height: 79), shape: shape, cutout: Palette.bg)
            drawLink(in: context, y: 46, health: memory)
            drawLink(in: context, y: 74, health: recordings)
        }
        .overlay {
            if shape != .mini(hasScreen: false) {
                GeometryReader { space in
                    let scale = min(space.size.width / Self.box.width, space.size.height / Self.box.height)
                    let originX = (space.size.width - Self.box.width * scale) / 2
                    let originY = (space.size.height - Self.box.height * scale) / 2
                    Glyph(.life, size: 28 * scale).foregroundStyle(Palette.fg)
                        .position(x: originX + 246 * scale, y: originY + 57 * scale)
                }
            }
        }
        .frame(height: Metrics.Settings.connectionPicture)
        .frame(maxWidth: .infinity)
        .accessibilityHidden(true)
    }

    private func drawLink(in context: GraphicsContext, y: CGFloat, health: ComputerConnectionPage.LineHealth) {
        switch health {
        case .up:
            context.line([CGPoint(x: 74, y: y), CGPoint(x: 178, y: y)], width: 6, Palette.ok)
        case .checking:
            context.line([CGPoint(x: 74, y: y), CGPoint(x: 178, y: y)], width: 6, Palette.frame)
        case .down, .notPaired:
            context.line([CGPoint(x: 74, y: y), CGPoint(x: 110, y: y)], width: 6, Palette.flag)
            context.line([CGPoint(x: 142, y: y), CGPoint(x: 178, y: y)], width: 6, Palette.flag)
        }
    }
}

/// Full connection details: addresses, individual checks, waiting uploads, and forget actions.
struct ConnectionDetailsPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(SyncStore.self) private var sync
    @Environment(OutsideThreadDoor.self) private var door

    private var connections: [Connection] {
        life.link.mark.glyph != .flag && sync.link.mark.glyph == .flag ? [.server, .life] : [.life, .server]
    }

    var body: some View {
        let view = settings.value
        SettingsPageScaffold(title: "Connection details", ask: .computer) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                ForEach(view?.macSteps(in: "devicesAndPairing") ?? []) { ComputerStepRow(step: $0) }
                ForEach(connections) { connection in
                    VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                        SettingsGroupTitle(title: connection.name)
                        ConnectionPage(connection: connection) { door.openSettings(.phone(.pair), zoom: .system) }
                    }
                }
                if let view { ConnectorAddress(address: view.connectorAddress) }
            }
        }
    }
}
