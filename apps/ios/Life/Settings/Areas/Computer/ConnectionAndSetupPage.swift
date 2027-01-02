import LifeActions
import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Computer's named place: its settings and pages under its picture.
struct ConnectionAndSetupPage: View {
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        NamedPlacePage(area: .computer) {
            LastKnownLine()
            ConnectionAndSetupTiles()
            if settings.value == nil { ReadWait(state: settings[""]) }
        } rows: {
            ConnectionAndSetupWaiting()
            ConnectionAndSetupRest()
        }
        .modifier(ConnectionAndSetupReads())
    }
}

/// What Connection and setup reads, wherever it is drawn.
struct ConnectionAndSetupReads: ViewModifier {
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(SyncStore.self) private var sync

    func body(content: Content) -> some View {
        content.task {
            async let settings: Void = settingsActions.refreshSettings()
            async let instructions: Void = settingsActions.refreshInstructions()
            async let voice = sync.readVoice()
            _ = await (settings, instructions, voice)
        }
    }
}

struct ConnectionAndSetupTiles: View {
    /// The settings a tile draws; any other is a row under them.
    static let drawn = [SettingsMap.unlockFromPhone, SettingsMap.screenOnPhone, openAtLogin]
    private static let openAtLogin = "openAtLogin"

    @Environment(VaultStore.self) private var vault
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<IntegrationList>.self) private var integrations
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @AppStorage(DeveloperPage.shownKey) private var isDeveloperShown = false

    var body: some View {
        let view = settings.value
        let link = life.link.mark
        let isLinked = link.glyph != .flag && !life.isOutOfReach
        let setup = ComputerSetup(view, integrations: integrations.value)
        PlaceTileGrid {
            PlaceTile(
                title: "Connection", words: link.word, isFlagged: !isLinked,
                zooming: { door.openSettings(.phone(.connection), zoom: .from($0)) }
            ) { ComputerPlacePicture(what: .link(isUp: isLinked)) }
            .accessibilityIdentifier(AID.settingsSection("devicesAndPairing"))
            PlaceTile(
                title: "Computer setup", words: setup.summary, isFlagged: setup.hasStopped,
                zooming: { door.openSettings(.computerSetup, zoom: .from($0)) }
            ) { ComputerPlacePicture(what: .steps(setup.steps.map(\.mark))) }
            unlockFromPhoneControl {
                let unlockState = vault.unlockStatus(view)
                PlaceSettingTile(
                    key: SettingsMap.unlockFromPhone,
                    words: unlockState.isOpen
                        ? unlockState.summary : "With \(vault.status?.biometry.name ?? "biometrics")",
                    missing: { _ in unlockState.isReady ? nil : unlockState.summary }
                ) { _ in ComputerPlacePicture(what: .unlock) }
            }
            PlaceSettingTile(key: SettingsMap.screenOnPhone, words: "Tap and type") { _ in
                ComputerPlacePicture(what: .screen)
            }
            PlaceSettingTile(key: Self.openAtLogin, words: "By itself") { _ in ComputerPlacePicture(what: .login) }
            developerTile {
                if isDeveloperShown {
                    PlaceTile(
                        title: "Developer", words: "Building and testing",
                        zooming: { door.openSettings(.developer, zoom: .from($0)) }
                    ) { ComputerPlacePicture(what: .developer) }
                }
            }
        }
    }
}

/// Under the tiles: what a switch still waits for.
struct ConnectionAndSetupWaiting: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?

    var body: some View {
        if let view = settings.value {
            let place = onboarding?.pendantPlace ?? .none
            let waiting = ConnectionAndSetupTiles.drawn.compactMap(view.setting)
                .filter {
                    isVisibleSetting($0, view: view, place: place) && $0.value.isOn && view.missingStep(of: $0) != nil
                }
            if let step = waiting.first.flatMap(view.missingStep) {
                let names = waiting.map(\.label).formatted(.list(type: .and))
                let does = waiting.count == 1 ? "does" : "do"
                SettingsFailure(text: "Setup not finished. Until then \(names) \(does) nothing.")
                    .padding(.bottom, Metrics.Spacing.s)
                ComputerStepButton(
                    step: step.id, title: "Set up on your computer", isWaiting: step.status == .waiting
                )
                .padding(.bottom, Metrics.Spacing.m)
            }
            unlockFromPhoneControl { UnlockSetupRow() }
        }
    }
}

/// Then whatever has no picture.
struct ConnectionAndSetupRest: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        if let view = settings.value {
            ForEach(SettingsMap.newSections(in: view)) { section in
                SettingsRowButton(
                    title: section.title, id: AID.settingsSection(section.id),
                    zooming: { door.openSettings(.section(section.id), zoom: .from($0)) }
                )
            }
            NamedPlaceFoot(area: .computer, drawn: Set(ConnectionAndSetupTiles.drawn))
        }
    }
}

/// The small pictures of Connection and setup, on one 140 by 80 box.
private struct ComputerPlacePicture: View {
    enum What: Equatable {
        case link(isUp: Bool)
        /// A dot for each step, those left first and large.
        case steps([ComputerSetup.Mark])
        case unlock, screen, login, developer
    }

    let what: What
    @Environment(ReadStore<SettingsView>.self) private var settings: ReadStore<SettingsView>?
    private static let laptop = CGRect(x: 20, y: 6, width: 100, height: 66)
    private static let dots = 18

    private var shape: ComputerShape { settings?.value?.hostComputer?.computerShape ?? .laptop }

    var body: some View {
        let shape = self.shape
        PlacePicture { context in
            switch what {
            case .link(let isUp): Self.link(isUp: isUp, shape: shape, in: context)
            case .steps(let steps): Self.steps(steps, in: context)
            case .unlock: Self.unlock(shape: shape, in: context)
            case .screen: Self.screen(in: context)
            case .login: context.laptop(in: Self.laptop, shape: shape)
            case .developer: Self.developer(in: context)
            }
        }
        .overlay {
            if what == .login, shape != .mini(hasScreen: false) {
                GeometryReader { space in
                    Glyph(.life, size: space.size.width * 0.17).foregroundStyle(Palette.fg)
                        .position(x: space.size.width / 2, y: space.size.height * 0.42)
                }
            }
        }
    }

    private static func link(isUp: Bool, shape: ComputerShape, in context: GraphicsContext) {
        context.block(CGRect(x: 4, y: 10, width: 32, height: 60), radius: 8, Palette.frame)
        context.block(CGRect(x: 7, y: 13, width: 26, height: 54), radius: 6, Palette.paper)
        let middle: CGFloat = 40
        let parts: [(CGFloat, CGFloat)] = isUp ? [(42, 68)] : [(42, 50), (60, 68)]
        for (from, to) in parts {
            context.line(
                [CGPoint(x: from, y: middle), CGPoint(x: to, y: middle)], width: 4, isUp ? Palette.fg : Palette.flag)
        }
        context.laptop(in: CGRect(x: 72, y: 18, width: 68, height: 45), shape: shape)
    }

    private static func steps(_ steps: [ComputerSetup.Mark], in context: GraphicsContext) {
        let ordered = Array((steps.filter(\.isLeft) + steps.filter { !$0.isLeft }).prefix(dots))
        for (index, mark) in ordered.enumerated() {
            let center = CGPoint(x: 12 + CGFloat(index % 6) * 23, y: 14 + CGFloat(index / 6) * 26)
            let radius: CGFloat = mark.isLeft ? 9 : 5
            let color: Color = !mark.isLeft ? Palette.frame : mark == .stopped ? Palette.flag : Palette.fg
            context.block(
                CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2),
                radius: radius, color)
        }
    }

    private static func unlock(shape: ComputerShape, in context: GraphicsContext) {
        context.laptop(in: laptop, shape: shape)
        context.block(CGRect(x: 58, y: 29, width: 24, height: 18), radius: 4, Palette.fg)
        // Open: its shackle ends above the body on one side.
        var shackle = Path()
        shackle.move(to: CGPoint(x: 64, y: 29))
        shackle.addLine(to: CGPoint(x: 64, y: 24))
        shackle.addArc(
            center: CGPoint(x: 70, y: 24), radius: 6, startAngle: .degrees(180), endAngle: .degrees(0), clockwise: false
        )
        context.stroke(shackle, with: .color(Palette.fg), style: StrokeStyle(lineWidth: 3.5, lineCap: .round))
    }

    private static func screen(in context: GraphicsContext) {
        context.block(CGRect(x: 20, y: 8, width: 100, height: 62), radius: 13, Palette.frame)
        context.block(CGRect(x: 24, y: 12, width: 92, height: 54), radius: 9, Palette.paper)
        context.block(CGRect(x: 32, y: 19, width: 42, height: 28), radius: 4, Palette.frame)
        context.block(CGRect(x: 56, y: 28, width: 50, height: 30), radius: 4, Palette.line)
        var pointer = Path()
        pointer.addLines([
            CGPoint(x: 84, y: 42), CGPoint(x: 84, y: 62), CGPoint(x: 89, y: 57), CGPoint(x: 93, y: 65),
            CGPoint(x: 97, y: 63), CGPoint(x: 93, y: 56), CGPoint(x: 100, y: 56),
        ])
        pointer.closeSubpath()
        context.fill(pointer, with: .color(Palette.fg))
    }

    private static func developer(in context: GraphicsContext) {
        context.line([CGPoint(x: 46, y: 20), CGPoint(x: 24, y: 40), CGPoint(x: 46, y: 60)], width: 5, Palette.fg)
        context.line([CGPoint(x: 94, y: 20), CGPoint(x: 116, y: 40), CGPoint(x: 94, y: 60)], width: 5, Palette.fg)
        context.line([CGPoint(x: 78, y: 14), CGPoint(x: 62, y: 66)], width: 5, Palette.fg)
    }
}

#if DEBUG
    #Preview("Connection and setup") { ConnectionAndSetupPage().areaPreview() }
    #Preview("Connection and setup, not read yet") { ConnectionAndSetupPage().areaPreview(isRead: false) }
    #Preview("Connection and setup: pictures") {
        PlaceTileGrid {
            PlaceTile(title: "Connection", words: "At home, direct") { ComputerPlacePicture(what: .link(isUp: true)) }
            PlaceTile(title: "Connection", words: "Not connected", isFlagged: true) {
                ComputerPlacePicture(what: .link(isUp: false))
            }
            PlaceTile(title: "Computer setup", words: "1 step stopped working", isFlagged: true) {
                ComputerPlacePicture(what: .steps([.left, .left, .stopped, .waiting, .done, .done, .done]))
            }
            PlaceTile(title: "Unlock from iPhone", words: "With \(PhoneBiometry.current.name)", isOn: true) {
                ComputerPlacePicture(what: .unlock)
            }
            PlaceTile(title: "Screen on your phone", words: "Tap and type", isOn: true) {
                ComputerPlacePicture(what: .screen)
            }
            PlaceTile(title: "Open at login", words: "Unknown") { ComputerPlacePicture(what: .login) }
            PlaceTile(title: "Developer", words: "Building and testing") { ComputerPlacePicture(what: .developer) }
        }
        .padding(Metrics.gutter)
        .background(Palette.bg)
    }
#endif
