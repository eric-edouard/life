import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// How this phone reaches the computer: two lines (Memory and Recordings), what to press if one fails, then its
/// settings and full details.
struct ComputerConnectionPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(SyncStore.self) private var sync
    @Environment(OutsideThreadDoor.self) private var door
    @State private var isChecking = false

    private var isMemoryUp: Bool { life.pairedOrigin != nil && life.link.mark.glyph != .flag && !life.isOutOfReach }
    private var isRecordingsUp: Bool { sync.server != nil && sync.link.mark.glyph != .flag }
    private var hasFailure: Bool { !isMemoryUp || !isRecordingsUp }

    private var subtitle: String {
        if isMemoryUp && isRecordingsUp { return "This iPhone reaches your computer" }
        if !isMemoryUp && !isRecordingsUp { return "Not connected" }
        return "One part doesn’t answer"
    }

    private var failureNote: String? {
        guard hasFailure else { return nil }
        if isMemoryUp && !isRecordingsUp {
            return ConnectionCheck.reason(.server, sync.outcome) ?? "New recordings wait safely on this iPhone."
        }
        return ConnectionCheck.reason(.life, life.outcome) ?? "Life can’t reach your computer right now."
    }

    var body: some View {
        let view = settings.value
        let shape = view?.hostComputer?.computerShape ?? .laptop
        SettingsPageScaffold(title: "Connection", question: subtitle, ask: .computer) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                RemindAgain(ids: ["outOfReach", "offline"], about: "When it can’t be reached")
                ConnectionLinesPicture(isMemoryUp: isMemoryUp, isRecordingsUp: isRecordingsUp, shape: shape)
                    .padding(.top, Metrics.Spacing.s)
                HStack(spacing: Metrics.Spacing.l) {
                    lineStatus(
                        title: "Memory", isUp: isMemoryUp,
                        detail: life.pairedOrigin == nil ? "Not paired" : isMemoryUp ? "Connected" : "No answer")
                    lineStatus(
                        title: "Recordings", isUp: isRecordingsUp,
                        detail: sync.server == nil ? "Not paired" : isRecordingsUp ? "Connected" : "No answer")
                }
                if hasFailure {
                    if let failureNote {
                        Text(failureNote).font(.titleLight).foregroundStyle(Palette.muted)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Button(PhoneCopy.tryAgain) { Task { await retry() } }
                        .buttonStyle(.pill(.filled, isBusy: isChecking))
                        .accessibilityIdentifier("connection.check")
                }
                VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
                    if let remote = view?.setting("connector.origin") {
                        SettingsRowButton(
                            title: "Away from home", detail: remote.now, id: AID.settingsRow(remote.key)
                        ) { door.openSetting(remote) }
                    }
                    if let connector = view?.setting("connector") {
                        SettingsLiveSwitch(
                            setting: connector, title: "Other apps can connect",
                            detail: "Off also disconnects this iPhone")
                    }
                    if let view {
                        let apps = ConnectedAppsPage.grouped(view.pairedApps).count
                        SettingsRowButton(
                            title: "Connected apps",
                            detail: apps == 0 ? "None" : apps == 1 ? "1 app" : "\(apps) apps",
                            id: AID.settingsSection("privacy.connectedApps")
                        ) { door.openSettings(.privacy(.connectedApps)) }
                    }
                    SettingsRowButton(title: GlanceCopy.pairAgain) {
                        door.openSettings(.phone(.pair))
                    }
                    SettingsRowButton(title: "Details", detail: "Addresses, checks, forget") {
                        door.openSettings(.connectionDetails)
                    }
                }
            }
        }
        .notesOpening(.connection)
        .task { await life.refreshSettings() }
    }

    private func lineStatus(title: String, isUp: Bool, detail: String) -> some View {
        VStack(spacing: Metrics.Spacing.optical) {
            Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
            Text(detail).font(isUp ? .line : .lineStrong).foregroundStyle(isUp ? Palette.ok : Palette.flag)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }

    private func retry() async {
        isChecking = true
        if !isMemoryUp { await life.refreshItems() }
        if !isRecordingsUp { await sync.checkNow() }
        isChecking = false
    }
}

/// Two lines between this iPhone and the computer: Memory on top, Recordings underneath.
private struct ConnectionLinesPicture: View {
    let isMemoryUp: Bool
    let isRecordingsUp: Bool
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
            drawLink(in: context, y: 46, isUp: isMemoryUp)
            drawLink(in: context, y: 74, isUp: isRecordingsUp)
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

    private func drawLink(in context: GraphicsContext, y: CGFloat, isUp: Bool) {
        if isUp {
            context.line([CGPoint(x: 74, y: y), CGPoint(x: 178, y: y)], width: 6, Palette.ok)
        } else {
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
                        ConnectionPage(connection: connection) { door.openSettings(.phone(.pair)) }
                    }
                }
                if let view { ConnectorAddress(address: view.connectorAddress) }
            }
        }
    }
}
