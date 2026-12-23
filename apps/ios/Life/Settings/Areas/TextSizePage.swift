import LifeUI
import LifeWire
import SwiftUI

/// Some of the thread's text and spacing changed together, in one sheet.
struct TextPart: Identifiable {
    enum Kind { case style, spacing, bubble }

    var id: String { title }
    let title: String
    let kind: Kind
    /// Each basic it changes, with its name there.
    let basics: [(name: String, label: String)]

    private static let styles: [(prefix: String, title: String)] = [
        ("greeting", "Greeting"), ("answer.heading2", "Large heading"), ("answer.heading3", "Small heading"),
        ("answer.body", "Answers"), ("answer.strong", "Bold text"), ("thread.secondary", "Secondary text"),
        ("thread.caption", "Captions"), ("owner.message", "Your messages"), ("answer.code", "Code"),
    ]
    private static let measures = [("size", "Size"), ("weight", "Weight"), ("lineSpacing", "Line spacing")]
    private static let gaps = [
        ("thread.speakerGap", "Between speakers"), ("thread.turnGap", "Between turns"),
        ("thread.gutter", "Screen edges"), ("thread.itemGap", "Between parts"),
        ("answer.paragraphGap", "Between paragraphs"), ("answer.headingBefore", "Above a heading"),
        ("answer.headingAfter", "Below a heading"), ("answer.listItemGap", "Between list items"),
        ("answer.listMarkerGap", "After a list mark"),
    ]
    private static let bubble = [
        ("owner.horizontalPadding", "Inside, left and right"), ("owner.verticalPadding", "Inside, top and bottom"),
        ("owner.inset", "Outside"), ("owner.statusGap", "Above the status"), ("owner.alignment", "Position"),
        ("owner.background", "Color"),
    ]

    /// Every basic Life has, once each; one with no name here keeps its description, so none is lost.
    static let all: [TextPart] = {
        let known = Set(DesignCatalog.basicDefinitions.map(\.name))
        func part(_ title: String, _ kind: Kind, _ basics: [(String, String)]) -> TextPart {
            TextPart(title: title, kind: kind, basics: basics.filter { known.contains($0.0) }.map { ($0.0, $0.1) })
        }
        let named =
            styles.map { style in part(style.title, .style, measures.map { ("\(style.prefix).\($0.0)", $0.1) }) }
            + [part("Spacing", .spacing, gaps), part("Message bubble", .bubble, bubble)]
        let listed = Set(named.flatMap(\.basics).map(\.name))
        let rest = DesignCatalog.basicDefinitions.filter { !listed.contains($0.name) }
        return (named + [part("Other", .spacing, rest.map { ($0.name, $0.description) })]).filter { !$0.basics.isEmpty }
    }()

    func isChanged(in catalog: DesignCatalog) -> Bool {
        basics.contains { catalog.value($0.name) != Self.standard($0.name) }
    }

    static func definition(_ name: String) -> DesignCatalog.BasicDefinition? {
        DesignCatalog.basicDefinitions.first { $0.name == name }
    }

    static func standard(_ name: String) -> String? { definition(name)?.default }
}

/// How big and how far apart the thread's words are, each part in its own sheet, over a sample drawn with them.
struct TextSizePage: View {
    static let title = "Text size and spacing"
    @Environment(LifeStore.self) private var life

    var body: some View {
        TextSizeContent().task { await life.refreshDesignCatalog() }
    }
}

private struct TextSizeContent: View {
    @Environment(LifeStore.self) private var life
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(\.designCatalog) private var catalog
    @State private var failure: String?
    @State private var isWriting = false

    var body: some View {
        SettingsPageScaffold(title: TextSizePage.title, ask: .phone) {
            ExampleFigure(
                caption: "Example",
                spoken: "You: When is my train? Life: At 14:10. It leaves from platform 4. Leave home by 13:30."
            ) {
                VStack(alignment: .leading, spacing: catalog.number("thread.speakerGap")) {
                    ThreadTurnQuestion(words: "When is my train?")
                    VStack(alignment: .leading, spacing: catalog.number("answer.headingAfter")) {
                        Text("At 14:10").font(.threadHeading3)
                        Text("It leaves from platform 4. Leave home by 13:30.").font(.threadBody)
                    }
                    .foregroundStyle(Palette.fg).fixedSize(horizontal: false, vertical: true)
                }
            }
            .padding(.bottom, Metrics.Spacing.l)
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            }
            ForEach(TextPart.all) { part in
                SettingsRowButton(title: part.title, detail: detail(part)) { door.open(.textPart(part)) }
            }
            if TextPart.all.contains(where: { $0.isChanged(in: catalog) }) {
                Button("Use standard for all", action: confirmReset).buttonStyle(.pill(.quiet, isBusy: isWriting))
                    .disabled(life.isOutOfReach || isWriting)
                    .padding(.top, Metrics.Spacing.l)
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    write(.undo)
                } label: {
                    Glyph(.undo)
                }
                .accessibilityLabel("Undo the last change")
                .disabled(life.isOutOfReach || isWriting)
            }
        }
    }

    private func detail(_ part: TextPart) -> String {
        let isChanged = part.isChanged(in: catalog)
        guard part.kind == .style, let size = part.basics.first(where: { $0.name.hasSuffix(".size") }) else {
            return isChanged ? "Changed" : "Standard"
        }
        return "\(catalog.value(size.name)) pt" + (isChanged ? ", changed" : "")
    }

    private func confirmReset() {
        door.open(
            .confirm(
                .init(
                    title: "Reset text and spacing?",
                    message: "Puts every text and spacing setting back to its default.",
                    action: "Use standard", isDestructive: true
                ) { write(.resetAll) }))
    }

    private func write(_ change: DesignChange) {
        (isWriting, failure) = (true, nil)
        Task {
            failure = await life.changeDesign(change)
            isWriting = false
        }
    }
}

/// One part's numbers and choices, each kept as he changes it.
struct TextPartSheet: View {
    let part: TextPart
    let close: () -> Void
    @Environment(LifeStore.self) private var life
    @Environment(\.designCatalog) private var catalog
    @Environment(\.dynamicTypeSize) private var size
    /// His picks on their way, shown at once.
    @State private var pending: [String: String] = [:]
    @State private var failure: String?
    /// The write under way: each waits for the one before, so Life keeps his picks in the order he made them.
    @State private var lastWrite: Task<Void, Never>?

    var body: some View {
        let changed = part.basics.filter { value($0.name) != TextPart.standard($0.name) }
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            ForEach(part.basics, id: \.name) { basic in
                let line =
                    size.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.xs))
                    : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
                line {
                    Text(basic.label).font(.rowTitle).foregroundStyle(Palette.fg)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    control(basic.name, label: basic.label)
                }
                .frame(minHeight: Metrics.Settings.row)
                .accessibilityElement(children: .contain)
                .accessibilityLabel(basic.label)
            }
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
            }
            if !changed.isEmpty {
                Button("Use standard") {
                    for basic in changed {
                        if let standard = TextPart.standard(basic.name) { set(basic.name, standard) }
                    }
                }
                .buttonStyle(.pill(.quiet))
                .padding(.top, Metrics.Spacing.s)
            }
        }
        .disabled(life.isOutOfReach)
        .sheetScroll { SheetHeader(title: part.title, close: close) }
        .fittedSheet()
    }

    private func value(_ name: String) -> String { pending[name] ?? catalog.value(name) }

    @ViewBuilder private func control(_ name: String, label: String) -> some View {
        let now = value(name)
        if let basic = TextPart.definition(name) {
            if let choices = basic.choices {
                // Colors he gave in words to Life are none of the choices, and stay until he picks one.
                let own = choices.contains(now) ? [] : [(choice: now, name: "Your own colors")]
                RowMenu(
                    title: label, choices: own + choices.map { (choice: $0, name: $0.capitalized) }, selection: now
                ) { set(name, $0) }
            } else if let min = basic.min, let max = basic.max {
                SettingStepper(
                    value: Binding(get: { Int(Double(now) ?? min) }, set: { set(name, "\($0)") }),
                    range: Int(min)...Int(max), step: name.hasSuffix(".weight") ? 50 : 1)
            }
        }
    }

    private func set(_ name: String, _ value: String) {
        (pending[name], failure) = (value, nil)
        let previous = lastWrite
        lastWrite = Task {
            await previous?.value
            if let refused = await life.changeDesign(.set(name, to: value)) { failure = refused }
            if pending[name] == value { pending[name] = nil }
        }
    }
}

#if DEBUG
    #Preview("Text size and spacing") { TextSizeContent().areaPreview() }
    #Preview("Text size and spacing, dark") { TextSizeContent().areaPreview().preferredColorScheme(.dark) }
    #Preview("Text size and spacing, large text") {
        TextSizeContent().areaPreview().dynamicTypeSize(.accessibility2)
    }
    #Preview("Answers") { TextPartSheet(part: TextPart.all[3]) { /* made up */  }.areaPreview() }
    #Preview("Message bubble, dark") {
        TextPartSheet(part: TextPart.all[10]) { /* made up */  }.areaPreview().preferredColorScheme(.dark)
    }
#endif
