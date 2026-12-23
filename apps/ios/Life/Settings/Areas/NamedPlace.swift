import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

extension SettingsArea {
    /// The page one level under an area, named for what it holds.
    var placeTitle: String {
        switch self {
        case .interruptions: "Alerts and wording"
        case .automation: "Agents and apps"
        case .aiUsage: "Accounts and models"
        case .privacy: "People and services"
        case .phone: "Text and messaging"
        case .pendant: "Voice and alerts"
        case .computer: "Connection and setup"
        }
    }

    /// What is in it, said on its door; nil: Computer's says how setup is.
    var placeWords: String? {
        switch self {
        case .interruptions: "Pendant alerts, deadlines, wording"
        case .automation: "Who works for you, and where it lands"
        case .aiUsage: "Accounts, thinking, AI by project"
        case .privacy: "Read receipts, logins, diagnostics"
        case .phone: "Text size, networks, permissions"
        case .pendant: "Your voice, names, light guide"
        case .computer: nil
        }
    }
}

/// The door from an area's page to its named place.
struct NamedPlaceRow: View {
    let area: SettingsArea
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        SettingsRowButton(
            title: area.placeTitle, detail: area.placeWords, id: AID.settingsMore(area.rawValue)
        ) { door.openSettings(.more(area)) }
    }
}

/// An area's named place: its tiles, then its rows. End the rows with `NamedPlaceFoot`, so nothing is out of reach.
struct NamedPlacePage<Tiles: View, Rows: View>: View {
    let area: SettingsArea
    @ViewBuilder let tiles: Tiles
    @ViewBuilder let rows: Rows

    var body: some View {
        PicturePage(title: area.placeTitle) {
            tiles
        } choices: {
            rows
        }
    }
}

/// The foot of a named place: what lives there that no tile draws, then "Changed by you".
struct NamedPlaceFoot: View {
    let area: SettingsArea
    /// The keys the page already draws.
    let drawn: Set<String>

    var body: some View {
        NamedPlaceRest(area: area, drawn: drawn)
        ChangedByYouRow(area: area)
    }
}

/// Whatever lives in a named place that the page doesn't draw, so a new setting needs no picture to be reachable.
struct NamedPlaceRest: View {
    let area: SettingsArea
    var drawn: Set<String> = []
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<InstructionsView>.self) private var instructions

    var body: some View {
        if let view = settings.value {
            let rest = view.settings.filter { isVisibleSetting($0, view: view) && !drawn.contains($0.id) }
            SettingGroups(groups: SettingsMap.groups(of: area, in: rest))
            // His defaults on everything that live here, written as his instructions.
            ForEach(
                (instructions.value?.defaults ?? []).filter {
                    SettingsMap.home(of: $0.setting.key, in: $0.section) == .more(area)
                }
            ) { row in
                LiveSettingRow(setting: row.setting, instruction: row.pick)
            }
        }
    }
}

extension EnvironmentValues {
    /// A tile alone on its row: its picture beside its words.
    @Entry var isPlaceTileWide = false
}

/// Tiles two across, the last one alone as wide as both; one across at accessibility sizes. A tile that draws nothing
/// leaves no hole.
struct PlaceTileGrid<Tiles: View>: View {
    /// The group's name over its tiles.
    var title: String?
    @ViewBuilder let tiles: Tiles
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let across = size.isAccessibilitySize ? 1 : 2
        Group(subviews: tiles) { all in
            if !all.isEmpty {
                VStack(alignment: .leading, spacing: Metrics.Spacing.row) {
                    if let title { SettingsGroupTitle(title: title) }
                    ForEach(Array(stride(from: 0, to: all.count, by: across)), id: \.self) { first in
                        let row = all[first..<min(first + across, all.count)]
                        HStack(alignment: .top, spacing: Metrics.Spacing.row) {
                            ForEach(row) { tile in tile }
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        .environment(\.isPlaceTileWide, across == 2 && row.count == 1)
                    }
                }
            }
        }
    }
}

/// A picture, its name and what it is now. With `isOn` the whole tile is its switch; with no `act` it does nothing.
struct PlaceTile<Picture: View>: View {
    let title: String
    let words: String
    /// What it is now needs him.
    var isFlagged = false
    var isOn: Bool?
    var act: (() -> Void)?
    /// `PlacePicture`, or product marks: fitted to 140 by 80, never read aloud.
    @ViewBuilder let picture: Picture
    @Environment(\.isPlaceTileWide) private var isWide

    var body: some View {
        let layout =
            isWide
            ? AnyLayout(HStackLayout(spacing: Metrics.Spacing.l))
            : AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.m))
        let button = Button {
            act?()
        } label: {
            layout {
                picture.frame(width: isWide ? Metrics.Settings.placePictureWide : nil)
                    .frame(height: Metrics.Settings.tilePicture)
                    .frame(maxWidth: isWide ? nil : .infinity)
                    .opacity(isOn == false ? 0.45 : 1)
                    .motion(Motion.standard, value: isOn)
                    .accessibilityHidden(true)
                if !isWide { Spacer(minLength: Metrics.Spacing.zero) }
                foot
            }
            .padding(Metrics.Spacing.l)
            .frame(
                maxWidth: .infinity, minHeight: isWide ? nil : Metrics.Settings.placeTile, maxHeight: .infinity
            )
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

    private var foot: some View {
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
}

/// One of Life's settings as a tile: a switch turns in place, anything else opens as it does from a row. Draws nothing
/// when Life doesn't send it, or it needs a pendant he doesn't have.
struct PlaceSettingTile<Picture: View>: View {
    let key: String
    /// Nil: the setting's own name.
    var title: String?
    /// What it says while nothing is wrong; nil: what the setting is now.
    var words: String?
    /// Why it does nothing yet, from whether it is on; nil: a missing step at the computer, for one that is on.
    var missing: ((Bool) -> String?)?
    /// Drawn from what the setting is now; a switch shows his tap at once.
    @ViewBuilder let picture: (SettingValue) -> Picture
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        if let setting = view?.setting(key), isVisibleSetting(setting, view: view) {
            tile(setting).accessibilityIdentifier(AID.settingsRow(key))
        }
    }

    @ViewBuilder private func tile(_ setting: Setting) -> some View {
        let name = title ?? setting.label
        if setting.control != .switch {
            let now = setting.isUnavailable ? "Unknown" : words ?? setting.now
            PlaceTile(title: name, words: now, act: { door.openSetting(setting) }) { picture(setting.value) }
        } else if setting.isUnavailable {
            PlaceTile(title: name, words: "Unknown") { picture(setting.value) }
        } else {
            LiveSwitch(setting: setting) { isOn, failure, set in
                let why = missing.map { $0(isOn) } ?? step(setting, isOn: isOn)
                PlaceTile(
                    title: name, words: failure ?? why ?? words ?? (isOn ? "On" : "Off"),
                    isFlagged: failure != nil || (isOn && why != nil), isOn: isOn, act: { set(!isOn) }
                ) { picture(.bool(isOn)) }
            }
        }
    }

    private func step(_ setting: Setting, isOn: Bool) -> String? {
        isOn && settings.value?.missingStep(of: setting) != nil ? "Setup not finished" : nil
    }
}

/// A tile's small drawing, on one 140 by 80 box.
struct PlacePicture: View {
    static var box: CGSize { CGSize(width: 140, height: 80) }

    let draw: (GraphicsContext) -> Void

    init(_ draw: @escaping (GraphicsContext) -> Void) { self.draw = draw }

    var body: some View {
        Canvas { context, size in
            var context = context
            context.scaleBy(x: size.width / Self.box.width, y: size.height / Self.box.height)
            draw(context)
        }
        .aspectRatio(Self.box, contentMode: .fit)
        .accessibilityHidden(true)
    }
}

extension GraphicsContext {
    /// A filled rounded block.
    func block(_ rect: CGRect, radius: CGFloat, _ color: Color) {
        fill(Path(roundedRect: rect, cornerRadius: radius, style: .continuous), with: .color(color))
    }

    /// A round-ended line through `points`.
    func line(_ points: [CGPoint], width: CGFloat, _ color: Color) {
        var path = Path()
        path.addLines(points)
        stroke(path, with: .color(color), style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
    }

    /// The drawn laptop, as wide as `rect`.
    func laptop(in rect: CGRect) {
        var inner = self
        inner.translateBy(x: rect.minX, y: rect.minY)
        inner.scaleBy(x: rect.width / 200, y: rect.width / 200)
        inner.block(CGRect(x: 18, y: 0, width: 164, height: 112), radius: 11, Palette.frame)
        inner.block(CGRect(x: 25, y: 7, width: 150, height: 98), radius: 5, Palette.paper)
        inner.block(CGRect(x: 0, y: 114, width: 200, height: 16), radius: 7, Palette.line)
    }
}

#if DEBUG
    /// Tiles in every state, an odd number of them.
    private struct PlaceTileSamples: View {
        @State private var isOn = true

        var body: some View {
            ScrollView {
                PlaceTileGrid(title: "Default apps") {
                    PlaceTile(title: "Opens", words: "What it is now", act: { /* made up */  }) { sample }
                    PlaceTile(title: "Needs you", words: "2 signed out", isFlagged: true, act: { /* made up */  }) {
                        sample
                    }
                    PlaceTile(title: "A switch", words: "By itself", isOn: isOn, act: { isOn.toggle() }) { sample }
                    PlaceTile(title: "A long name on a switch", words: "Off", isOn: false, act: { /* made up */  }) {
                        sample
                    }
                    PlaceTile(title: "Unknown", words: "Unknown") { sample }
                }
                .padding(Metrics.gutter)
            }
            .background(Palette.bg)
        }

        private var sample: some View {
            PlacePicture { $0.laptop(in: CGRect(x: 20, y: 6, width: 100, height: 66)) }
        }
    }

    #Preview("Named place: tiles") { PlaceTileSamples() }
    #Preview("Named place: tiles, dark") { PlaceTileSamples().preferredColorScheme(.dark) }
    #Preview("Named place: tiles, largest text") { PlaceTileSamples().dynamicTypeSize(.accessibility5) }
#endif
