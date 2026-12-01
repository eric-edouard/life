import A2UICore
import A2UIJSON
import A2UISwiftUI
import BasicCatalog
import BasicCatalogSwiftUI
import JSONSchema
import LifeConnector
import SwiftUI
import UIKit

/// One component of the design catalog, drawn through Google's A2UI v1.0 SwiftUI renderer (`LifeA2UICatalog`):
/// `life-catalog.json` defines the canonical closed schema (semantic tokens only — no raw sizes or hex colors),
/// `design-catalog.json` (served live from `<state>/design/`) holds the templates, and every visual element renders
/// natively with Life's tokens (`Palette`, `Metrics`, `Typography`, `Glyph`, and pill buttons).
///
/// The served entry wins when this build can draw it; else the bundled one (`DesignCatalog.component`), so one bad edit
/// falls back for that component alone. Every surface runs under `MessageProcessor(validationConfig: .strict)`.
struct CatalogComponent: View {
    /// The answer block kind it draws (`place`, `phrase`).
    let name: String
    /// Its data: each param's value by name, bound into the A2UI `dataModel`.
    let data: [String: String]
    /// The action its data offers, when a button fires a `CatalogAction`.
    var tap: (CatalogAction) -> Void = { _ in }
    @Environment(\.designCatalog) private var catalog

    var body: some View {
        if let entry = catalog.component(name), entry.isSupported {
            let payload = entry.envelopeJSON(surfaceID: name, catalogID: LifeA2UICatalog.id, data: data)
            LifeA2UISurface(surfaceID: name, payload: payload) { eventName, context in
                if eventName == CatalogAction.copyText.rawValue, let text = context["text"] {
                    UIPasteboard.general.string = text
                }
                if let action = CatalogAction(rawValue: eventName) { tap(action) }
            }
        }
    }

    /// Renders a dynamic A2UI v1.0 `createSurface` payload (for blocks whose shape varies at runtime, like `QuestionBlock`).
    @ViewBuilder static func surface(
        id: String,
        payload: String,
        onEvent: @escaping @MainActor @Sendable (String, [String: String]) -> Void = { _, _ in }
    ) -> some View {
        LifeA2UISurface(surfaceID: id, payload: payload, onEvent: onEvent)
    }
}

/// Life's derived A2UI v1.0 catalog: inherits standard layout, bindings, accessibility, and strict JSON Schema
/// validation from `BasicCatalog` while extending `Text`, `Row`, `Column`, `Icon`, `Badge`, and `Face` with
/// Life's canonical semantic tokens from `life-catalog.json`.
enum LifeA2UICatalog {
    static let id = LifeCatalogSpec.current.catalogId

    private static func customAPI(name: String, fallback: AnyComponentAPI? = nil) -> AnyComponentAPI {
        if let json = LifeCatalogSpec.current.schemaJSON(for: name),
            let schema = try? Schema(instance: json, remoteSchemas: A2UICommonSchema.allSchemas)
        {
            return AnyComponentAPI(name: name, schema: schema)
        }
        if let fallback { return fallback }
        do {
            return AnyComponentAPI(name: name, schema: try Schema(instance: "{}"))
        } catch {
            preconditionFailure("Empty JSON schema failed to parse: \(error)")
        }
    }

    static let catalog: Catalog<ComponentImplementation> = {
        let base = BasicCatalogImplementation.makeCatalog(version: .v10, locale: .current)
        let componentsByName = base.components

        let lifeText = ComponentImplementation(
            api: customAPI(
                name: "Text",
                fallback: componentsByName["Text"].map { AnyComponentAPI(name: $0.name, schema: $0.schema) })
        ) { node in LifeA2UIText(node: node) }

        let lifeRow = ComponentImplementation(
            api: customAPI(
                name: "Row", fallback: componentsByName["Row"].map { AnyComponentAPI(name: $0.name, schema: $0.schema) }
            )
        ) { node in LifeA2UIRow(node: node) }

        let lifeColumn = ComponentImplementation(
            api: customAPI(
                name: "Column",
                fallback: componentsByName["Column"].map { AnyComponentAPI(name: $0.name, schema: $0.schema) })
        ) { node in LifeA2UIColumn(node: node) }

        let lifeIcon: ComponentImplementation =
            componentsByName["Icon"].map { api in
                ComponentImplementation(api: api) { node in LifeA2UIIcon(node: node) }
            } ?? BasicCatalogImplementation.icon

        let lifeBadge = ComponentImplementation(api: customAPI(name: "Badge")) { node in LifeA2UIBadge(node: node) }
        let lifeFace = ComponentImplementation(api: customAPI(name: "Face")) { node in LifeA2UIFace(node: node) }
        let lifeProgress = ComponentImplementation(api: customAPI(name: "Progress")) { node in
            LifeA2UIProgress(node: node)
        }

        let derived = try? base.derive(
            id: id,
            components: [
                .keep("Card"),
                .keep("Image"),
                .keep("List"),
                .keep("Button"),
                .keep("Divider"),
                .keep("CheckBox"),
                .keep("ChoicePicker"),
                .keep("TextField"),
                .keep("Tabs"),
                .add(lifeText),
                .add(lifeRow),
                .add(lifeColumn),
                .add(lifeIcon),
                .add(lifeBadge),
                .add(lifeFace),
                .add(lifeProgress),
            ]
        )
        return derived ?? base
    }()
}

// MARK: - Life semantic A2UI v1.0 components

private func lifeSpacing(_ token: String?) -> CGFloat {
    switch token {
    case "xs": Metrics.Spacing.xs
    case "s": Metrics.Spacing.s
    case "l": Metrics.Spacing.l
    default: Metrics.Spacing.m
    }
}

private struct LifeA2UIText: View {
    let node: Node

    private var text: String { node.string(for: "text") ?? "" }
    private var role: String {
        node.string(for: "role") ?? (node.string(for: "variant") == "caption" ? "caption" : "body")
    }

    var body: some View {
        let rendered = (try? AttributedString(markdown: text)) ?? AttributedString(text)
        let base = Text(rendered).font(step).fixedSize(horizontal: false, vertical: true)
        if let colour { base.foregroundStyle(colour) } else { base }
    }

    private var step: TypeStep {
        switch role {
        case "title": .rowTitle
        case "strong": .bodyStrong
        case "muted": .line
        case "caption": .meta
        case "mono": .monoDetail
        default: .body15
        }
    }

    private var colour: Color? {
        switch role {
        case "muted": Palette.muted
        case "caption": Palette.faint
        default: nil
        }
    }
}

private struct LifeA2UIRow: View {
    let node: Node
    @Environment(\.a2uiCatalogs) private var catalogs
    @Environment(\.a2uiDefaultCatalogID) private var defaultCatalogID

    private var children: [Node] {
        node.renderedChildren(for: "children", in: catalogs, defaultCatalogID: defaultCatalogID)
    }

    private var align: VerticalAlignment {
        switch node.string(for: "align") {
        case "center": .center
        case "end": .bottom
        default: .top
        }
    }

    private var justify: String { node.string(for: "justify") ?? "start" }
    private var isDistributed: Bool {
        justify == "spaceBetween" || justify == "spaceAround" || justify == "spaceEvenly"
    }

    var body: some View {
        let items = children
        HStack(alignment: align, spacing: isDistributed ? 0 : lifeSpacing(node.string(for: "gap"))) {
            if justify == "end" || justify == "center" || justify == "spaceAround" || justify == "spaceEvenly" {
                Spacer(minLength: 0)
            }
            ForEach(Array(items.enumerated()), id: \.element.id) { index, child in
                let isWeighted = child.double(for: "weight") != nil || child.int(for: "weight") != nil
                ComponentNodeView(node: child)
                    .frame(maxWidth: (isWeighted || justify == "stretch") ? .infinity : nil)
                if isDistributed, index < items.count - 1 { Spacer(minLength: 0) }
            }
            if justify == "center" || justify == "spaceAround" || justify == "spaceEvenly" {
                Spacer(minLength: 0)
            }
        }
        .frame(maxWidth: (isDistributed || justify == "stretch") ? .infinity : nil)
    }
}

private struct LifeA2UIColumn: View {
    let node: Node
    @Environment(\.a2uiCatalogs) private var catalogs
    @Environment(\.a2uiDefaultCatalogID) private var defaultCatalogID

    private var children: [Node] {
        node.renderedChildren(for: "children", in: catalogs, defaultCatalogID: defaultCatalogID)
    }

    private var align: HorizontalAlignment {
        switch node.string(for: "align") {
        case "center": .center
        case "end": .trailing
        default: .leading
        }
    }

    var body: some View {
        VStack(alignment: align, spacing: lifeSpacing(node.string(for: "gap"))) {
            ForEach(children, id: \.id) { child in
                ComponentNodeView(node: child)
            }
        }
        .frame(
            maxWidth: node.string(for: "align") == "stretch" ? .infinity : nil,
            alignment: Alignment(horizontal: align, vertical: .center))
    }
}

private struct LifeA2UIIcon: View {
    let node: Node

    private var mark: Glyph.Mark {
        switch node.string(for: "name") ?? "" {
        case "locationOn", "location_on": .pin
        case "calendarToday", "calendar_today", "event": .calendar
        case "mail": .bubble
        case "search": .search
        case "person": .person
        case "check": .tick
        case "close": .close
        case "arrowBack", "arrow_back": .back
        case "mic": .mic
        case "send": .send
        default: .pin
        }
    }

    var body: some View {
        Glyph(mark)
            .foregroundStyle(Palette.muted)
            .frame(width: Metrics.disc, height: Metrics.disc)
            .background(Palette.tint, in: .circle)
            .accessibilityHidden(true)
    }
}

private struct LifeA2UIBadge: View {
    let node: Node

    private var text: String { node.string(for: "text") ?? "" }
    private var tone: Color {
        switch node.string(for: "tone") {
        case "flag": Palette.flag
        case "ai": Palette.ai
        case "ok": Palette.ok
        default: Palette.muted
        }
    }

    var body: some View {
        Text(text)
            .font(.metaStrong)
            .foregroundStyle(tone)
            .padding(.horizontal, Metrics.Spacing.s)
            .padding(.vertical, Metrics.Spacing.xs)
            .background(tone.opacity(Metrics.Opacity.wash), in: .capsule)
    }
}

private struct LifeA2UIFace: View {
    let node: Node

    private var initials: String { String((node.string(for: "initials") ?? "").prefix(2)) }
    private var diameter: CGFloat {
        node.string(for: "size") == "profile" ? Metrics.profileFace : Metrics.disc
    }

    var body: some View {
        Text(initials)
            .font(node.string(for: "size") == "profile" ? .profileName : .lineStrong)
            .foregroundStyle(Palette.fg)
            .frame(width: diameter, height: diameter)
            .background(Palette.tint, in: .circle)
            .accessibilityHidden(true)
    }
}

private struct LifeA2UIProgress: View {
    let node: Node

    private var value: Double { min(max(node.double(for: "value") ?? 0, 0), 1) }
    private var tone: Color {
        switch node.string(for: "tone") {
        case "flag": Palette.flag
        case "ai": Palette.ai
        case "ok": Palette.ok
        default: Palette.fg
        }
    }

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Palette.tint)
                Capsule().fill(tone).frame(width: geo.size.width * value)
            }
        }
        .frame(height: Metrics.Spacing.s)
        .accessibilityValue("\(Int((value * 100).rounded())) percent")
    }
}

private struct LifeA2UICardStyle: A2UICardStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.content
            .padding(.vertical, Metrics.Spacing.m)
            .padding(.horizontal, Metrics.Spacing.l)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}

private struct LifeA2UIButtonStyle: A2UIButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        switch configuration.variant {
        case .borderless:
            configuration.label
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(.rect)
                .opacity(configuration.isPressed ? 0.7 : 1)
        case .primary, .standard:
            let isFilled = configuration.variant == .primary
            configuration.label
                .multilineTextAlignment(.center)
                .font(.bodyStrong)
                .foregroundStyle(isFilled ? Palette.on : Palette.fg)
                .padding(.horizontal, Metrics.Spacing.l)
                .padding(.vertical, Metrics.Spacing.s)
                .frame(maxWidth: .infinity, minHeight: PillStyle.Size.row.rawValue)
                .background(isFilled ? Palette.fg : Palette.tint, in: .capsule)
                .opacity(configuration.isDisabled ? Metrics.Opacity.faded : configuration.isPressed ? 0.7 : 1)
                .contentShape(.capsule)
        }
    }
}

// MARK: - Surface host & action bridge

private final class LifeA2UIActionBridge: ActionHandling, @unchecked Sendable {
    let onEvent: @MainActor @Sendable (String, [String: String]) -> Void

    init(onEvent: @escaping @MainActor @Sendable (String, [String: String]) -> Void) {
        self.onEvent = onEvent
    }

    nonisolated func handle(action: ResolvedAction, from surfaceID: String) {
        guard case .event(let name, let context, _) = action.identity else { return }
        var strings: [String: String] = [:]
        if let context {
            for (key, value) in context {
                if let text = value.stringValue { strings[key] = text }
            }
        }
        let callback = onEvent
        Task { @MainActor in callback(name, strings) }
    }

    nonisolated func handle(error: RendererError, from surfaceID: String) {}
}

private struct LifeA2UISurface: View {
    let surfaceID: String
    let payload: String
    let onEvent: @MainActor @Sendable (String, [String: String]) -> Void
    @State private var model: LifeA2UISurfaceHost

    init(
        surfaceID: String,
        payload: String,
        onEvent: @escaping @MainActor @Sendable (String, [String: String]) -> Void
    ) {
        self.surfaceID = surfaceID
        self.payload = payload
        self.onEvent = onEvent
        _model = State(initialValue: LifeA2UISurfaceHost(surfaceID: surfaceID, payload: payload, onEvent: onEvent))
    }

    var body: some View {
        ZStack(alignment: .leading) {
            if let surface = model.surface {
                A2UISwiftUI.Surface(viewModel: surface, catalog: LifeA2UICatalog.catalog)
                    .foregroundStyle(Palette.fg)
                    .a2uiCardStyle(LifeA2UICardStyle())
                    .a2uiButtonStyle(LifeA2UIButtonStyle())
            }
        }
        .onChange(of: payload) { _, newPayload in
            model = LifeA2UISurfaceHost(surfaceID: surfaceID, payload: newPayload, onEvent: onEvent)
        }
    }
}

@MainActor
private final class LifeA2UISurfaceHost {
    let processor: MessageProcessor
    private let bridge: LifeA2UIActionBridge
    let surfaceID: String

    var surface: SurfaceViewModel? {
        processor.surfaceGroupModel.surfacesMap[surfaceID]
    }

    init(
        surfaceID: String,
        payload: String,
        onEvent: @escaping @MainActor @Sendable (String, [String: String]) -> Void
    ) {
        self.surfaceID = surfaceID
        let bridge = LifeA2UIActionBridge(onEvent: onEvent)
        self.bridge = bridge
        self.processor = MessageProcessor(
            catalogs: [LifeA2UICatalog.catalog],
            actionHandler: bridge,
            validationConfig: .strict
        )
        if let message = try? MessageParser().parse(jsonString: payload) {
            processor.process(message: message)
        }
    }
}
