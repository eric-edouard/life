import LifeSettingsMeta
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
        case .security: "More"
        case .phone: "Text and messaging"
        case .pendant: "Voices and words"
        case .computer: "Connection and setup"
        }
    }

    /// What is in it, said on its door; nil: Computer's says how setup is.
    var placeWords: String? {
        switch self {
        case .interruptions: "Pendant alerts, deadlines, wording"
        case .automation: "Who works for you, and where it lands"
        case .aiUsage: "Accounts, thinking, AI by project"
        case .privacy: "Read receipts, diagnostics"
        case .security: nil
        case .phone: "Text size, networks, permissions"
        case .pendant: "Your voice, names, spelling"
        case .computer: nil
        }
    }
}

/// The door from an area's page to its named place.
struct NamedPlaceRow: View {
    let area: SettingsArea
    var detail: String?
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        SettingsRowButton(
            title: area.placeTitle, detail: detail ?? area.placeWords, id: AID.settingsMore(area.rawValue),
            zooming: { door.openSettings(.more(area), zoom: .from($0)) }
        )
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
        changedByYouRow { ChangedByYouRow(area: area) }
    }
}

/// Whatever lives in a named place that the page doesn't draw, so a new setting needs no picture to be reachable.
struct NamedPlaceRest: View {
    let area: SettingsArea
    var drawn: Set<String> = []
    /// A group the tiles above already name: its rows follow them without saying it again.
    var headed: String?
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?

    var body: some View {
        if let view = settings.value {
            let place = onboarding?.pendantPlace ?? .none
            let rest = view.settings.filter {
                isVisibleSetting($0, view: view, place: place) && !drawn.contains($0.id)
            }
            SettingGroups(
                groups: SettingsMap.groups(of: area, in: rest).map {
                    $0.title == headed ? .init(title: "", entries: $0.entries) : $0
                })
        }
    }
}

/// Tiles as `PlaceTileFit` stands them: on the phone two across, the last one alone as wide as both; one across at
/// accessibility sizes. A tile that draws nothing leaves no hole.
struct PlaceTileGrid<Tiles: View>: View {
    /// The group's name over its tiles.
    var title: String?
    @ViewBuilder let tiles: Tiles
    @Environment(\.dynamicTypeSize) private var size
    private var fit = PlaceTileFit()

    init(title: String? = nil, @ViewBuilder tiles: () -> Tiles) {
        (self.title, self.tiles) = (title, tiles())
    }

    var body: some View {
        Group(subviews: tiles) { all in
            if !all.isEmpty {
                let across = fit.across(
                    of: all.count, spacing: Metrics.Spacing.row, isAccessibilitySize: size.isAccessibilitySize)
                VStack(alignment: .leading, spacing: Metrics.Spacing.row) {
                    if let title { SettingsGroupTitle(title: title) }
                    ForEach(Array(stride(from: 0, to: all.count, by: across)), id: \.self) { first in
                        let row = all[first..<min(first + across, all.count)]
                        HStack(alignment: .top, spacing: Metrics.Spacing.row) {
                            ForEach(row) { tile in tile }
                            fit.filler(across - row.count)
                        }
                        .fixedSize(horizontal: false, vertical: true)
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
    private let zoomKey: String?
    private let act: ((String?) -> Void)?
    /// `PlacePicture`, or product marks: fitted to 140 by 80, never read aloud.
    @ViewBuilder let picture: Picture
    @Environment(\.dynamicTypeSize) private var size
    @State private var zoomScope = UUID()
    private var fit = PlaceTileFit()

    init(
        title: String, words: String, isFlagged: Bool = false, isOn: Bool? = nil, act: (() -> Void)? = nil,
        @ViewBuilder picture: () -> Picture
    ) {
        (self.title, self.words, self.isFlagged, self.isOn, self.zoomKey) = (title, words, isFlagged, isOn, nil)
        self.act = act.map { run in { _ in run() } }
        self.picture = picture()
    }

    /// A tile that opens a pushed page or sheet with native source zoom.
    init(
        title: String, words: String, isFlagged: Bool = false,
        zooming act: @escaping (_ zoomFrom: String) -> Void,
        @ViewBuilder picture: () -> Picture
    ) {
        (self.title, self.words, self.isFlagged, self.isOn, self.zoomKey) = (title, words, isFlagged, nil, title)
        self.act = { if let source = $0 { act(source) } }
        self.picture = picture()
    }

    var body: some View {
        let source = zoomKey.map { zoomID(zoomScope, $0) }
        let button = Button {
            act?(source)
        } label: {
            PlaceTileLayout(isStacked: fit.isStacked(isAccessibilitySize: size.isAccessibilitySize)) {
                picture.frame(maxWidth: .infinity)
                    .frame(height: Metrics.Settings.tilePicture)
                    .opacity(isOn == false ? 0.45 : 1)
                    .motion(Motion.standard, value: isOn)
                    .accessibilityHidden(true)
                foot
            }
            .padding(Metrics.Spacing.l)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
            .contentShape(.rect)
        }
        .buttonStyle(SpringPressStyle(pressedScale: 0.97))
        .allowsHitTesting(act != nil)
        .pageZoomSource(source)

        if let isOn {
            button.accessibilityRepresentation {
                Toggle(isOn: Binding(get: { isOn }, set: { _ in act?(source) })) {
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
        // A switch keeps clear of the name over it, at its own size.
        VStack(alignment: .leading, spacing: isOn == nil ? Metrics.Spacing.optical : Metrics.Spacing.s) {
            Text(title).font(.rowTitle).foregroundStyle(Palette.fg)
            HStack(spacing: Metrics.Spacing.s) {
                Text(words).font(.line).foregroundStyle(isFlagged ? Palette.flag : Palette.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if let isOn {
                    RowSwitch(title: title, isOn: isOn) { _ in /* the tile's own tap */ }
                        .fixedSize().allowsHitTesting(false)
                }
            }
        }
        .multilineTextAlignment(.leading)
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// A tile's picture over its words, these at its foot; beside them once the tile is as wide as a phone's column, which
/// half of the Duo's never is.
private struct PlaceTileLayout: Layout {
    let isStacked: Bool

    private func isWide(_ width: CGFloat) -> Bool { !isStacked && width >= Metrics.Settings.placeTileWide }

    private func wordsWidth(_ width: CGFloat) -> CGFloat {
        isWide(width) ? width - Metrics.Settings.placePictureWide - Metrics.Spacing.l : width
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard subviews.count == 2 else { return .zero }
        let width = proposal.width ?? subviews[1].sizeThatFits(.unspecified).width
        let words = subviews[1].sizeThatFits(.init(width: wordsWidth(width), height: nil)).height
        let picture = Metrics.Settings.tilePicture
        let natural =
            isWide(width)
            ? max(picture, words)
            : max(picture + Metrics.Spacing.m + words, Metrics.Settings.placeTile - Metrics.Spacing.l * 2)
        // As tall as the tile beside it.
        guard let height = proposal.height, height.isFinite else { return CGSize(width: width, height: natural) }
        return CGSize(width: width, height: max(natural, height))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard subviews.count == 2 else { return }
        let picture = Metrics.Settings.tilePicture
        let words = ProposedViewSize(width: wordsWidth(bounds.width), height: nil)
        if isWide(bounds.width) {
            subviews[0].place(
                at: CGPoint(x: bounds.minX, y: bounds.midY), anchor: .leading,
                proposal: .init(width: Metrics.Settings.placePictureWide, height: picture))
            subviews[1].place(at: CGPoint(x: bounds.maxX, y: bounds.midY), anchor: .trailing, proposal: words)
        } else {
            subviews[0].place(at: bounds.origin, proposal: .init(width: bounds.width, height: picture))
            PlaceTileFit.placeWords(subviews[1], in: bounds, proposal: words)
        }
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
    @Environment(OnboardingStore.self) private var onboarding: OnboardingStore?
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let view = settings.value
        if let setting = view?.setting(key),
            isVisibleSetting(setting, view: view, place: onboarding?.pendantPlace ?? .none)
        {
            tile(setting).accessibilityIdentifier(AID.settingsRow(key))
        }
    }

    @ViewBuilder private func tile(_ setting: Setting) -> some View {
        let name = title ?? setting.label
        if setting.control != .switch {
            let now = setting.isUnavailable ? "Unknown" : words ?? setting.now
            PlaceTile(title: name, words: now, zooming: { door.openSetting(setting, zoom: .from($0)) }) {
                picture(setting.value)
            }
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

    /// The drawn computer, as wide as `rect`: a laptop or Mac mini (with or without a screen).
    func laptop(in rect: CGRect, shape: ComputerShape = .laptop, cutout: Color = Palette.tile) {
        var inner = self
        inner.translateBy(x: rect.minX, y: rect.minY)
        inner.scaleBy(x: rect.width / 200, y: rect.width / 200)
        switch shape {
        case .laptop:
            inner.block(CGRect(x: 18, y: 0, width: 164, height: 112), radius: 11, Palette.frame)
            inner.block(CGRect(x: 25, y: 7, width: 150, height: 98), radius: 5, Palette.paper)
            inner.block(CGRect(x: 0, y: 114, width: 200, height: 16), radius: 7, Palette.line)
        case .mini(hasScreen: true):
            inner.block(CGRect(x: 86, y: 104, width: 28, height: 22), radius: 0, Palette.line)
            inner.block(CGRect(x: 62, y: 124, width: 76, height: 6), radius: 3, Palette.line)
            inner.block(CGRect(x: 8, y: 0, width: 184, height: 112), radius: 10, Palette.frame)
            inner.block(CGRect(x: 15, y: 7, width: 170, height: 98), radius: 4.5, Palette.paper)
            inner.block(CGRect(x: 139, y: 101, width: 60, height: 31), radius: 10, cutout)
            inner.block(CGRect(x: 142, y: 104, width: 54, height: 26), radius: 7.27, Palette.faint)
            inner.block(CGRect(x: 151.35, y: 118.56, width: 5.19, height: 2.49), radius: 1.25, Palette.line)
            inner.block(CGRect(x: 159.65, y: 118.56, width: 5.19, height: 2.49), radius: 1.25, Palette.line)
            inner.fill(
                Path(ellipseIn: CGRect(x: 183.85, y: 118.04, width: 3.53, height: 3.53)), with: .color(Palette.fg))
        case .mini(hasScreen: false):
            inner.block(CGRect(x: 16, y: 104, width: 168, height: 5), radius: 2.5, Palette.line)
            inner.block(CGRect(x: 26, y: 32, width: 148, height: 72), radius: 19.92, Palette.faint)
            inner.block(CGRect(x: 51.62, y: 72.32, width: 14.23, height: 6.83), radius: 3.42, Palette.line)
            inner.block(CGRect(x: 74.38, y: 72.32, width: 14.23, height: 6.83), radius: 3.42, Palette.line)
            inner.fill(
                Path(ellipseIn: CGRect(x: 140.7, y: 70.9, width: 9.68, height: 9.68)), with: .color(Palette.fg))
        }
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
    #Preview("Named place: tiles, Duo") {
        PlaceTileSamples().frame(width: Metrics.cardReadingWidth)
    }
    #Preview("Named place: tiles, largest text") { PlaceTileSamples().dynamicTypeSize(.accessibility5) }
#endif
