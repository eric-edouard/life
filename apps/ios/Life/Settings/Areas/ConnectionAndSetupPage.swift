import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Computer's settings and pages under its picture, each a tile that draws how it is now, its switch on it.
struct ConnectionAndSetupPage: View {
    @Environment(LifeStore.self) private var life

    var body: some View {
        PicturePage(title: "Connection and setup") {
            ConnectionAndSetupTiles()
        } choices: {
            ConnectionAndSetupRows()
        }
        .task {
            async let settings: Void = life.refreshSettings()
            async let instructions: Void = life.refreshInstructions()
            _ = await (settings, instructions)
        }
    }
}

private struct ConnectionAndSetupTiles: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @AppStorage(DeveloperPage.shownKey) private var isDeveloperShown = false

    var body: some View {
        let view = settings.value
        let link = life.link.mark
        let isLinked = link.glyph != .flag && !life.isOutOfReach
        let steps = view?.macSteps ?? []
        let setup = ComputerSetupPage.summary(of: steps)
        SetupTileGrid {
            SetupTile(
                title: "Connection", words: link.word, isFlagged: !isLinked, drawing: .link(isUp: isLinked)
            ) { door.openSettings(.phone(.connection)) }
            .accessibilityIdentifier(AID.settingsSection("devicesAndPairing"))
            SetupTile(
                title: "Computer setup", words: setup,
                isFlagged: steps.contains { $0.status.needsHim || $0.status == .waiting },
                drawing: .steps(steps.map(\.status))
            ) { door.openSettings(.computerSetup) }
            ForEach(ConnectionAndSetupTile.shown(in: view)) { tile in
                ConnectionAndSetupSwitch(tile: tile)
            }
            if isDeveloperShown {
                SetupTile(title: "Developer", words: "Building and testing", drawing: .developer) {
                    door.openSettings(.developer)
                }
            }
        }
        if view == nil { ReadWait(state: settings[""]) }
    }
}

/// A setting drawn as a tile: which picture, and what it says while nothing is wrong.
private struct ConnectionAndSetupTile: Identifiable {
    let setting: Setting
    let drawing: SetupDrawing.What
    let words: String
    var id: String { setting.key }

    /// Any other setting of the page is a row under the tiles, so a new one needs no picture to be reachable.
    static func shown(in view: SettingsView?) -> [ConnectionAndSetupTile] {
        guard let view else { return [] }
        return SettingsMap.groups(of: .computer, in: view.settings).flatMap(\.entries).flatMap(\.keys)
            .compactMap(view.setting).filter { isVisibleSetting($0, view: view) }.compactMap(Self.init)
    }

    private init?(_ setting: Setting) {
        switch setting.key {
        case SettingsMap.unlockFromPhone: (drawing, words) = (.unlock, "With Face ID")
        case SettingsMap.screenOnPhone: (drawing, words) = (.screen, "Tap and type")
        case "voice.listensToCalls": (drawing, words) = (.calls, "People are not told")
        case "openAtLogin": (drawing, words) = (.login, "By itself")
        default: return nil
        }
        self.setting = setting
    }
}

private struct ConnectionAndSetupSwitch: View {
    let tile: ConnectionAndSetupTile
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        let setting = tile.setting
        Group {
            if setting.isUnavailable {
                SetupTile(title: setting.label, words: "Unknown", drawing: tile.drawing)
            } else {
                LiveSwitch(setting: setting) { isOn, failure, set in
                    let missing = missing(isOn: isOn)
                    SetupTile(
                        title: setting.label, words: failure ?? missing ?? tile.words,
                        isFlagged: failure != nil || (isOn && missing != nil), drawing: tile.drawing, isOn: isOn
                    ) { set(!isOn) }
                }
            }
        }
        .accessibilityIdentifier(AID.settingsRow(setting.key))
    }

    /// Why it does nothing yet.
    private func missing(isOn: Bool) -> String? {
        if tile.drawing == .unlock { return UnlockState.now(settings.value).word }
        return isOn && settings.value?.missingStep(of: tile.setting) != nil ? "Setup not finished" : nil
    }
}

/// Under the tiles: what a switch still waits for, then whatever has no picture.
private struct ConnectionAndSetupRows: View {
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        if let view = settings.value {
            let tiles = ConnectionAndSetupTile.shown(in: view)
            let waiting = tiles.map(\.setting).filter { $0.value.isOn && view.missingStep(of: $0) != nil }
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
            UnlockSetupRow()
            ForEach(SettingsMap.newSections(in: view)) { section in
                SettingsRowButton(title: section.title, id: AID.settingsSection(section.id)) {
                    door.openSettings(.section(section.id))
                }
            }
            AreaMoreFoot(area: .computer, drawn: Set(tiles.map(\.id)))
        }
    }
}

/// Tiles two across, more where there is room, one at accessibility sizes.
private struct SetupTileGrid<Tiles: View>: View {
    @ViewBuilder let tiles: Tiles
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let least: CGFloat = Metrics.Settings.setupTileMin * (size.isAccessibilitySize ? 2 : 1)
        LazyVGrid(
            columns: [GridItem(.adaptive(minimum: least), spacing: Metrics.Spacing.row)],
            spacing: Metrics.Spacing.row
        ) { tiles }
    }
}

/// A picture, its name and what it is now. With `isOn` the whole tile is its switch; with no `act` it does nothing.
private struct SetupTile: View {
    let title: String
    let words: String
    var isFlagged = false
    let drawing: SetupDrawing.What
    var isOn: Bool?
    var act: (() -> Void)?

    var body: some View {
        let button = Button {
            act?()
        } label: {
            VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                SetupDrawing(what: drawing).frame(height: Metrics.Settings.tilePicture)
                    .frame(maxWidth: .infinity)
                    .opacity(isOn == false ? 0.45 : 1)
                    .motion(Motion.standard, value: isOn)
                Spacer(minLength: Metrics.Spacing.zero)
                VStack(alignment: .leading, spacing: Metrics.Spacing.optical) {
                    Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
                    HStack(spacing: Metrics.Spacing.s) {
                        Text(words).font(.line).foregroundStyle(isFlagged ? Palette.flag : Palette.muted)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if let isOn {
                            RowSwitch(title: title, isOn: isOn) { _ in /* the tile's own tap */ }
                                .allowsHitTesting(false)
                        }
                    }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(Metrics.Spacing.l)
            .frame(maxWidth: .infinity, minHeight: Metrics.Settings.setupTile, maxHeight: .infinity)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .allowsHitTesting(act != nil)

        if let isOn {
            button.accessibilityRepresentation {
                Toggle(isOn: Binding(get: { isOn }, set: { _ in act?() })) {
                    Text(title)
                    Text(words)
                }
            }
        } else {
            button.accessibilityElement(children: .combine)
                .accessibilityRemoveTraits(act == nil ? .isButton : [])
        }
    }
}

/// The small pictures of Connection and setup, on one 140 by 80 box.
private struct SetupDrawing: View {
    enum What: Equatable {
        case link(isUp: Bool)
        /// A dot for each step, those left first and large.
        case steps([MacStep.Status])
        case unlock, screen, calls, login, developer
    }

    let what: What
    private static let box = CGSize(width: 140, height: 80)
    private static let laptop = CGRect(x: 20, y: 6, width: 100, height: 66)
    private static let waves: [CGFloat] = [5, 11, 18, 9, 22, 14, 7, 16, 24, 10, 18, 8, 13, 5]
    private static let dots = 18

    var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / Self.box.width, y: size.height / Self.box.height)
            switch what {
            case .link(let isUp): Self.link(isUp: isUp, in: context)
            case .steps(let steps): Self.steps(steps, in: context)
            case .unlock: Self.unlock(in: context)
            case .screen: Self.screen(in: context)
            case .calls: Self.calls(in: context)
            case .login: Self.laptop(in: Self.laptop, context)
            case .developer: Self.developer(in: context)
            }
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .overlay {
            if what == .login {
                GeometryReader { space in
                    Glyph(.life, size: space.size.width * 0.17).foregroundStyle(Palette.fg)
                        .position(x: space.size.width / 2, y: space.size.height * 0.42)
                }
            }
        }
        .accessibilityHidden(true)
    }

    private static func fill(_ rect: CGRect, _ radius: CGFloat, _ color: Color, _ context: GraphicsContext) {
        context.fill(Path(roundedRect: rect, cornerRadius: radius, style: .continuous), with: .color(color))
    }

    private static func line(_ points: [CGPoint], _ color: Color, _ width: CGFloat, _ context: GraphicsContext) {
        var path = Path()
        path.addLines(points)
        context.stroke(
            path, with: .color(color), style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
    }

    private static func laptop(in rect: CGRect, _ context: GraphicsContext) {
        var context = context
        context.translateBy(x: rect.minX, y: rect.minY)
        context.scaleBy(x: rect.width / 200, y: rect.width / 200)
        fill(CGRect(x: 18, y: 0, width: 164, height: 112), 11, Palette.frame, context)
        fill(CGRect(x: 25, y: 7, width: 150, height: 98), 5, Palette.paper, context)
        fill(CGRect(x: 0, y: 114, width: 200, height: 16), 7, Palette.line, context)
    }

    private static func link(isUp: Bool, in context: GraphicsContext) {
        fill(CGRect(x: 4, y: 10, width: 32, height: 60), 8, Palette.frame, context)
        fill(CGRect(x: 7, y: 13, width: 26, height: 54), 6, Palette.paper, context)
        let middle: CGFloat = 40
        let parts: [(CGFloat, CGFloat)] = isUp ? [(42, 68)] : [(42, 50), (60, 68)]
        for (from, to) in parts {
            line(
                [CGPoint(x: from, y: middle), CGPoint(x: to, y: middle)], isUp ? Palette.fg : Palette.flag, 4, context)
        }
        laptop(in: CGRect(x: 72, y: 18, width: 68, height: 45), context)
    }

    private static func steps(_ steps: [MacStep.Status], in context: GraphicsContext) {
        let isLeft: (MacStep.Status) -> Bool = { $0.needsHim || $0 == .waiting }
        let ordered = Array((steps.filter(isLeft) + steps.filter { !isLeft($0) }).prefix(dots))
        for (index, status) in ordered.enumerated() {
            let center = CGPoint(x: 12 + CGFloat(index % 6) * 23, y: 14 + CGFloat(index / 6) * 26)
            let radius: CGFloat = isLeft(status) ? 9 : 5
            let color: Color = !isLeft(status) ? Palette.frame : status == .broken ? Palette.flag : Palette.fg
            fill(
                CGRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2), radius,
                color, context)
        }
    }

    private static func unlock(in context: GraphicsContext) {
        laptop(in: laptop, context)
        fill(CGRect(x: 58, y: 29, width: 24, height: 18), 4, Palette.fg, context)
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
        fill(CGRect(x: 20, y: 8, width: 100, height: 62), 13, Palette.frame, context)
        fill(CGRect(x: 24, y: 12, width: 92, height: 54), 9, Palette.paper, context)
        fill(CGRect(x: 32, y: 19, width: 42, height: 28), 4, Palette.frame, context)
        fill(CGRect(x: 56, y: 28, width: 50, height: 30), 4, Palette.line, context)
        var pointer = Path()
        pointer.addLines([
            CGPoint(x: 84, y: 42), CGPoint(x: 84, y: 62), CGPoint(x: 89, y: 57), CGPoint(x: 93, y: 65),
            CGPoint(x: 97, y: 63), CGPoint(x: 93, y: 56), CGPoint(x: 100, y: 56),
        ])
        pointer.closeSubpath()
        context.fill(pointer, with: .color(Palette.fg))
    }

    /// Both sides of a call.
    private static func calls(in context: GraphicsContext) {
        for index in waves.indices {
            let left: CGFloat = 8 + CGFloat(index) * 9
            let mine: CGFloat = waves[index] * 0.7
            let theirs: CGFloat = waves[index * 5 % waves.count] * 0.7
            fill(CGRect(x: left, y: 22 - mine, width: 5, height: mine * 2), 2.5, Palette.fg, context)
            fill(CGRect(x: left, y: 58 - theirs, width: 5, height: theirs * 2), 2.5, Palette.ai, context)
        }
    }

    private static func developer(in context: GraphicsContext) {
        line([CGPoint(x: 46, y: 20), CGPoint(x: 24, y: 40), CGPoint(x: 46, y: 60)], Palette.fg, 5, context)
        line([CGPoint(x: 94, y: 20), CGPoint(x: 116, y: 40), CGPoint(x: 94, y: 60)], Palette.fg, 5, context)
        line([CGPoint(x: 78, y: 14), CGPoint(x: 62, y: 66)], Palette.fg, 5, context)
    }
}

#if DEBUG
    /// Every tile, with made-up states.
    private struct SetupTileSamples: View {
        @State private var isOn = true

        var body: some View {
            ScrollView {
                SetupTileGrid {
                    SetupTile(title: "Connection", words: "At home, direct", drawing: .link(isUp: true))
                    { /* made up */  }
                    SetupTile(
                        title: "Connection", words: "Not connected", isFlagged: true, drawing: .link(isUp: false)
                    ) { /* made up */  }
                    SetupTile(
                        title: "Computer setup", words: "4 steps left", isFlagged: true,
                        drawing: .steps([.needed, .needed, .broken, .waiting] + Array(repeating: .done, count: 11))
                    ) { /* made up */  }
                    SetupTile(title: "Unlock from iPhone", words: "With Face ID", drawing: .unlock, isOn: isOn) {
                        isOn.toggle()
                    }
                    SetupTile(title: "Screen on your phone", words: "Tap and type", drawing: .screen, isOn: isOn) {
                        isOn.toggle()
                    }
                    SetupTile(
                        title: "Listens to calls", words: "Setup not finished", isFlagged: true, drawing: .calls,
                        isOn: true
                    ) { /* made up */  }
                    SetupTile(title: "Listens to calls", words: "People are not told", drawing: .calls, isOn: false) {
                        /* made up */
                    }
                    SetupTile(title: "Open at login", words: "Unknown", drawing: .login)
                    SetupTile(title: "Developer", words: "Building and testing", drawing: .developer) { /* made up */  }
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.bg)
        }
    }

    #Preview("Connection and setup: tiles") { SetupTileSamples() }
    #Preview("Connection and setup: tiles, dark") { SetupTileSamples().preferredColorScheme(.dark) }
    #Preview("Connection and setup: largest text") { SetupTileSamples().dynamicTypeSize(.accessibility5) }
#endif
