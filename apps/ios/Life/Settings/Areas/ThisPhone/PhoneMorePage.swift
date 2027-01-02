import LifeMessaging
import LifeNavigation
import LifeSettingsMeta
import LifeOnboarding
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// The phone's named place: its settings and pages under their pictures.
struct PhoneMorePage: View {
    @Environment(LifeStore.self) private var life
    @Environment(MessagingStore.self) private var messaging
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(SyncStore.self) private var sync
    @Environment(CaptureStore.self) private var capture

    var body: some View {
        PhoneMoreContent(
            values: .now(life: life, messaging: messaging, onboarding: onboarding, sync: sync, capture: capture)
        )
        .modifier(PhoneMoreReads(life: life))
    }
}

/// What Text and messaging reads, wherever it is drawn.
struct PhoneMoreReads: ViewModifier {
    let life: LifeStore
    @Environment(ReadStore<InstructionsView>.self) private var instructions
    @Environment(MessagingStore.self) private var messaging
    @Environment(OnboardingStore.self) private var onboarding
    @Environment(\.scenePhase) private var scene

    func body(content: Content) -> some View {
        content
            .task {
                async let settings: Void = life.refreshSettings()
                async let design: Void = life.refreshDesignCatalog()
                async let chats: Void = messaging.list.refresh()
                async let integrations: Void = life.refreshIntegrations()
                if instructions.value == nil { await life.refreshInstructions() }
                _ = await (settings, design, chats, integrations)
            }
            .task(id: scene) {
                guard scene == .active else { return }
                await onboarding.permissions.refresh()
            }
    }
}

/// What the phone itself knows, drawn on the tiles.
struct PhoneMoreValues {
    struct Filters: Equatable { let all, on: Int }

    /// Empty until iOS has answered.
    var permissions = PhonePermissions([])
    /// Nil until the chat list is read, as `filters`.
    var networks: [MessagingNetwork]?
    var filters: Filters?
    /// Nil: some reading is neither fine nor failing.
    var diagnostics: String?
    var computer = DiagnosticsLink.up
    var pendant: DiagnosticsLink?

    @MainActor static func now(
        life: LifeStore, messaging: MessagingStore, onboarding: OnboardingStore, sync: SyncStore,
        capture: CaptureStore
    ) -> PhoneMoreValues {
        let list = messaging.list
        return PhoneMoreValues(
            permissions: onboarding.permissions.lines(hasNoPendant: onboarding.effectiveHasNoPendant),
            networks: list.read.value == nil ? nil : life.messagingNetworks,
            filters: list.read.value.map { read in
                Filters(all: read.filters.count, on: read.filters.count { list.isOn($0) })
            },
            diagnostics: DiagnosticsView.summary(life: life, sync: sync, capture: capture),
            computer: DiagnosticsView.computerLink(life), pendant: DiagnosticsView.pendantLink(capture, sync))
    }
}

private struct PhoneMoreContent: View {
    var values = PhoneMoreValues()
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        NamedPlacePage(area: .phone) {
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                LastKnownLine()
                PhoneMoreTiles(values: values)
            }
        } rows: {
            PhoneMoreFoot()
            if settings.value == nil { ReadWait(state: settings[""]) }
        }
    }
}

struct PhoneMoreFoot: View {
    var body: some View {
        NamedPlaceFoot(area: .phone, drawn: [SettingsMap.siri, SettingsMap.promptSuggestions])
    }
}

struct PhoneMoreTiles: View {
    let values: PhoneMoreValues
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(\.designCatalog) private var catalog
    @Environment(OutsideThreadDoor.self) private var door

    private static let notRead = "Not read yet"

    var body: some View {
        PlaceTileGrid { phoneTiles }
        PlaceTileGrid(title: "Messaging") { messagingTiles }
    }

    @ViewBuilder private var phoneTiles: some View {
        let changed = TextDesign.standards(TextDesign.all, in: catalog).count
        PlaceTile(
            title: TextSizePage.title,
            words: changed == 0 ? "Standard" : changed == 1 ? "1 change" : "\(changed) changes",
            zooming: { door.openSettings(.textAndSpacing, zoom: .from($0)) }
        ) { TextSizePicture() }
        PlaceSettingTile(key: SettingsMap.siri) { _ in PhonePlacePicture(what: .siri) }
        PlaceTile(
            title: "Permissions", words: values.permissions.summary ?? "Unknown",
            isFlagged: values.permissions.missing > 0,
            zooming: { door.open(.settings(.phoneSheet(.permissions)), zoom: .from($0)) }
        ) { PermissionsPicture(lines: values.permissions.lines) }
        PlaceSettingTile(key: SettingsMap.promptSuggestions, title: "Suggestions") { _ in SuggestionPicture() }
        PlaceTile(
            title: "Diagnostics", words: values.diagnostics ?? "Nothing failing",
            isFlagged: values.diagnostics == DiagnosticsView.needsAttention,
            zooming: { door.openSettings(.phone(.diagnostics), zoom: .from($0)) }
        ) { PhonePlacePicture(what: .links(computer: values.computer, pendant: values.pendant)) }
    }

    @ViewBuilder private var messagingTiles: some View {
        let networks = NetworksNow(values.networks ?? [])
        PlaceTile(
            title: "Messaging networks", words: values.networks == nil ? Self.notRead : networks.words,
            isFlagged: networks.isFlagged, zooming: { door.openSettings(.messagingNetworks, zoom: .from($0)) }
        ) { NetworksPicture(networks: networks) }
        .accessibilityIdentifier(AID.settingsSection("messaging"))
        PlaceTile(
            title: "Chat filters", words: filterWords, zooming: { door.openSettings(.chatFilters, zoom: .from($0)) }
        ) { PhonePlacePicture(what: .filters(isOn: (values.filters?.on ?? 0) > 0)) }
    }

    private var filterWords: String {
        guard let filters = values.filters else { return Self.notRead }
        return filters.on > 0 ? "\(filters.on) on" : filters.all > 0 ? "None on" : "None yet"
    }
}

/// His networks at a glance: what needs him, else how many are signed in.
private struct NetworksNow {
    let held: [MessagingNetwork]
    let offered: [MessagingNetwork]

    init(_ networks: [MessagingNetwork]) {
        (held, offered) = (MessagingNetwork.sorted(networks), networks.filter(\.isOffered))
    }

    var isFlagged: Bool { held.contains(where: \.isFlagged) }

    var words: String {
        let flagged = held.filter(\.isFlagged)
        let areSignedOut = flagged.allSatisfy { $0.connection == "Signed out" }
        if flagged.count > 1 { return "\(flagged.count) \(areSignedOut ? "signed out" : "need you")" }
        if let one = flagged.first {
            return areSignedOut ? "\(one.label) signed out" : "\(one.label): \(one.connection)"
        }
        return held.isEmpty ? "None yet" : "\(held.count { $0.connection == MessagingNetwork.signedIn }) signed in"
    }
}

/// Up to four of his networks' own marks; the first he could add, faint, while he has none.
private struct NetworksPicture: View {
    let networks: NetworksNow

    var body: some View {
        let isEmpty = networks.held.isEmpty
        HStack(spacing: Metrics.Spacing.s) {
            ForEach(isEmpty ? networks.offered.prefix(3) : networks.held.prefix(4)) { network in
                ProductMark(
                    product: KnownProduct(id: network.source), name: network.label, size: PhonePlacePicture.mark,
                    isOn: !isEmpty)
            }
        }
    }
}

private struct PermissionsPicture: View {
    let lines: [PhonePermissions.Line]

    var body: some View {
        HStack(spacing: Metrics.Spacing.s) {
            ForEach(lines.prefix(4)) { line in
                Glyph(line.permission.mark, size: PhonePlacePicture.mark).foregroundStyle(Palette.fg)
                    .opacity(line.isMissing ? 0.3 : 1)
            }
        }
    }
}

private struct TextSizePicture: View {
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: Metrics.Spacing.s) {
            Text("A").font(.settingsFigure)
            Text("A").font(.settingsState)
        }
        .foregroundStyle(Palette.fg)
        .dynamicTypeSize(.large)
    }
}

private struct SuggestionPicture: View {
    var body: some View {
        Text("Book a taxi too?").font(.line).foregroundStyle(Palette.fg.opacity(0.7))
            .padding(.horizontal, Metrics.Spacing.m).padding(.vertical, Metrics.Spacing.s)
            .background(Palette.frame.opacity(0.5), in: .capsule)
            .dynamicTypeSize(.large)
    }
}

/// The small drawings of Text and messaging, on one 140 by 80 box.
private struct PhonePlacePicture: View {
    enum What: Equatable {
        case siri
        case links(computer: DiagnosticsLink, pendant: DiagnosticsLink?)
        case filters(isOn: Bool)
    }

    static let mark: CGFloat = 28
    private static let voice: [CGFloat] = [8, 18, 30, 22, 34, 20, 28, 14, 7]

    let what: What

    var body: some View {
        PlacePicture { context in
            switch what {
            case .siri:
                for (index, height) in Self.voice.enumerated() {
                    let left: CGFloat = 18 + CGFloat(index) * 12
                    context.block(
                        CGRect(x: left, y: 40 - height, width: 6, height: height * 2), radius: 3, Palette.ai)
                }
            case .links(let computer, let pendant): Self.links(computer, pendant, in: context)
            case .filters(let isOn):
                context.block(CGRect(x: 8, y: 12, width: 86, height: 14), radius: 7, Palette.fg)
                context.block(
                    CGRect(x: 46, y: 33, width: 86, height: 14), radius: 7, isOn ? Palette.frame : Palette.fg)
                context.block(CGRect(x: 8, y: 54, width: 86, height: 14), radius: 7, Palette.fg)
            }
        }
    }

    private static func links(_ computer: DiagnosticsLink, _ pendant: DiagnosticsLink?, in whole: GraphicsContext) {
        var context = whole
        // Two things stand in the middle, three fill the box.
        if pendant == nil { context.translateBy(x: 21, y: 0) }
        context.block(CGRect(x: 10, y: 20, width: 22, height: 42), radius: 6, Palette.frame)
        link(from: 37, to: 49, computer, in: context)
        context.block(CGRect(x: 54, y: 27, width: 34, height: 28), radius: 4, Palette.frame)
        guard let pendant else { return }
        link(from: 93, to: 101, pendant, in: context)
        context.block(CGRect(x: 105, y: 28, width: 26, height: 26), radius: 13, Palette.frame)
    }

    /// Whole when it holds; its two ends when it doesn't.
    private static func link(from start: CGFloat, to end: CGFloat, _ link: DiagnosticsLink, in context: GraphicsContext)
    {
        let color: Color = link == .up ? Palette.ok : link == .down ? Palette.flag : Palette.faint
        let ends: [(CGFloat, CGFloat)] = link == .up ? [(start, end)] : [(start, start + 1), (end - 1, end)]
        for (from, to) in ends {
            context.line([CGPoint(x: from, y: 41), CGPoint(x: to, y: 41)], width: 4, color)
        }
    }
}

#if DEBUG
    private enum PhoneMoreSample {
        static let networks = NetworkSample.held
        static let permissions = PhonePermissions([
            .init(.notifications, .allowed), .init(.microphone, .off), .init(.location, .allowed),
            .init(.camera, .allowed),
        ])
    }

    #Preview("Text and messaging") {
        PhoneMoreContent(
            values: .init(
                permissions: PhoneMoreSample.permissions, networks: PhoneMoreSample.networks,
                filters: .init(all: 2, on: 1), diagnostics: "Everything works", pendant: .up)
        ).areaPreview()
    }
    #Preview("Text and messaging, dark, off and failing") {
        PhoneMoreContent(
            values: .init(
                permissions: PhoneMoreSample.permissions, networks: NetworkSample.offered,
                filters: .init(all: 0, on: 0), diagnostics: DiagnosticsView.needsAttention, computer: .down,
                pendant: .resting)
        ).areaPreview(["phone.siri": "false"]).preferredColorScheme(.dark)
    }
    #Preview("Text and messaging, unknown") { PhoneMoreContent().areaPreview(unknown: ["phone.siri"]) }
    #Preview("Text and messaging, nothing read") { PhoneMoreContent().areaPreview(isRead: false) }
    #Preview("Text and messaging, largest text") {
        PhoneMoreContent(values: .init(networks: PhoneMoreSample.networks)).areaPreview().dynamicTypeSize(
            .accessibility5)
    }
#endif
