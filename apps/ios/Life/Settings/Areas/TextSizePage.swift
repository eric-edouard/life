import LifeNavigation
import LifeUI
import LifeWire
import SwiftUI

/// How big and how far apart the thread's words are, changed under an answer drawn with them.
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
    @State private var pick: TextPick
    /// Under his finger, not sent yet.
    @State private var held: [String: String] = [:]
    /// Sent, until Life's own copy says the same.
    @State private var sent: [String: String] = [:]
    @State private var isDragging = false
    /// The size two fingers started from, in percent.
    @State private var pinchStart: Double?
    /// The write under way: each waits for the one before, so Life keeps his picks in the order he made them.
    @State private var lastWrite: Task<Void, Never>?
    /// How many of Life's changes each of his made here, the newest last: Undo takes back a whole one.
    @State private var steps: [Int] = []
    @State private var isWriting = false
    @State private var failure: String?

    init(pick: TextPick = TextPick()) { _pick = State(initialValue: pick) }

    private typealias Choices<Choice> = [(choice: Choice, name: String)]
    /// Nil: every style at once.
    private static let styles: Choices<String?> = {
        var all: Choices<String?> = [(choice: nil, name: "All text")]
        for style in TextDesign.styles { all.append((choice: style.id, name: style.title)) }
        return all
    }()
    private static let gaps: Choices<String> = TextDesign.gaps.map { (choice: $0.id, name: $0.title) }
    /// Neither of Life's named colours: a pair he picks.
    private static let own = "own"
    private static let colors: Choices<String> = {
        var all: Choices<String> = []
        for color in TextDesign.definition(TextDesign.color)?.choices ?? [] {
            all.append((choice: color, name: color.capitalized))
        }
        return all + [(choice: own, name: "Your own colors")]
    }()

    /// The look as his changes have it, whatever has reached Life.
    private var shown: DesignCatalog { catalog.changing(sent.merging(held) { _, new in new }) }

    var body: some View {
        PicturePage(title: TextSizePage.title) {
            TextSizeSample(pick: pick, choose: { pick = $0 }, pinch: pinch)
                .environment(\.designCatalog, shown)
                .padding(.horizontal, -Metrics.gutter)
        } choices: {
            if let failure {
                Text(failure).font(.line).foregroundStyle(Palette.flag).fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, Metrics.Spacing.m)
            }
            ChoiceSelector(
                label: "What to change", choices: [(.text, "Text"), (.gaps, "Spacing"), (.bubble, "Your bubble")],
                selection: pick.mode
            ) { pick.mode = $0 }
            controls
                .padding(.top, Metrics.Spacing.l)
                .disabled(life.isOutOfReach)
            resets
        }
        // A colour he had not rested on yet still goes.
        .onDisappear(perform: release)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button(action: undo) { Glyph(.undo) }
                    .accessibilityLabel("Undo the last change")
                    .disabled(life.isOutOfReach || isWriting)
            }
        }
    }

    @ViewBuilder private var controls: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            switch pick.mode {
            case .text:
                TextPickMenu(
                    title: "Change", choices: Self.styles, selection: pick.style
                ) { pick.style = $0 }
                if let style = pick.style {
                    ForEach(TextDesign.measures, id: \.id) { slider("\(style).\($0.id)", $0.title, step: $0.step) }
                } else {
                    TextSlider(
                        title: "Size", value: TextDesign.scale(of: shown), range: TextDesign.scales, unit: "%",
                        isDragging: $isDragging, release: release
                    ) { change(TextDesign.sizes(at: $0)) }
                }
            case .gaps:
                TextPickMenu(title: "Change", choices: Self.gaps, selection: pick.gap) { pick.gap = $0 }
                slider(pick.gap, "Space")
            case .bubble:
                ForEach(TextDesign.bubble) { slider($0.id, $0.title) }
                bubblePlaceAndColor
            }
        }
    }

    @ViewBuilder private var bubblePlaceAndColor: some View {
        let color = shown.value(TextDesign.color)
        TextFieldName("Position").padding(.top, Metrics.Spacing.s)
        ChoiceSelector(
            label: "Position", choices: [("right", "Right"), ("center", "Center")],
            selection: shown.value(TextDesign.position)
        ) { commit([TextDesign.position: $0]) }
        TextPickMenu(title: "Color", choices: Self.colors, selection: BubbleColors(color) == nil ? color : Self.own) {
            commit([TextDesign.color: $0 == Self.own ? BubbleColors.start.value : $0])
        }
        .padding(.top, Metrics.Spacing.s)
        if let own = BubbleColors(color) {
            BubbleColorPickers(colors: own) { change([TextDesign.color: $0.value]) }
                // The system's picker says no end: sent once he rests on a colour.
                .task(id: held[TextDesign.color]) { await settleColor() }
        }
    }

    private func slider(_ name: String, _ title: String, step: Double = 1) -> some View {
        let basic = TextDesign.definition(name)
        return TextSlider(
            title: title, value: shown.number(name), range: (basic?.min ?? 0)...(basic?.max ?? 96), step: step,
            isDragging: $isDragging, release: release
        ) { value in
            if let basic { change([name: TextDesign.written(value, for: basic)]) }
        }
    }

    /// The basics the page shows now.
    private var shownNames: [String] {
        switch pick.mode {
        case .text:
            pick.style.map { TextDesign.names(of: $0) } ?? TextDesign.styles.map { "\($0.id).size" }
        case .gaps: TextDesign.gaps.map(\.id)
        case .bubble: TextDesign.bubble.map(\.id) + [TextDesign.position, TextDesign.color]
        }
    }

    @ViewBuilder private var resets: some View {
        let mine = TextDesign.standards(shownNames, in: shown)
        let all = TextDesign.standards(TextDesign.all, in: shown)
        Group {
            if !mine.isEmpty {
                Button("Use standard") { commit(mine) }
            } else if !all.isEmpty {
                Button("Use standard for all", action: confirmReset)
            }
        }
        .buttonStyle(.pill(.quiet))
        .disabled(life.isOutOfReach)
        .padding(.top, Metrics.Spacing.l)
    }

    private func confirmReset() {
        door.open(
            .confirm(
                .init(
                    title: "Reset text and spacing?",
                    message: "Puts every text and spacing setting back to its default.",
                    action: "Use standard", isDestructive: true, act: resetAll)), zoom: .system)
    }

    private func resetAll() {
        write {
            let refused = await life.changeDesign(.resetAll)
            if refused == nil { steps.append(1) }
            return refused
        }
    }
}

extension TextSizeContent {
    private func pinch(_ magnification: Double, isOver: Bool) {
        guard !life.isOutOfReach else { return }
        let style = pick.mode == .text ? pick.style.flatMap { TextDesign.definition("\($0).size") } : nil
        let now = style.map { shown.number($0.name) } ?? TextDesign.scale(of: shown)
        let start = pinchStart ?? now
        pinchStart = isOver ? nil : start
        if let style {
            held[style.name] = TextDesign.written(start * magnification, for: style)
        } else {
            held.merge(TextDesign.sizes(at: start * magnification)) { _, new in new }
        }
        if isOver { release() }
    }

    /// Drawn at once; sent when his finger lifts.
    private func change(_ values: [String: String]) {
        held.merge(values) { _, new in new }
        // VoiceOver's steps come with no finger down. A colour waits for `settleColor`.
        if !isDragging, values[TextDesign.color] == nil { release() }
    }

    private func release() { commit(held) }

    private func settleColor() async {
        guard let color = held[TextDesign.color] else { return }
        do {
            try await Task.sleep(for: .seconds(0.6))
        } catch {
            return
        }
        commit([TextDesign.color: color])
    }

    /// Sends what differs from what Life has, or was already sent.
    private func commit(_ values: [String: String]) {
        for name in values.keys { held[name] = nil }
        let changed = values.filter { (sent[$0.key] ?? catalog.value($0.key)) != $0.value }
        guard !changed.isEmpty else { return }
        sent.merge(changed) { _, new in new }
        failure = nil
        let previous = lastWrite
        lastWrite = Task {
            await previous?.value
            var done = 0
            for (name, value) in changed.sorted(by: { $0.key < $1.key }) {
                if let refused = await life.changeDesign(.set(name, to: value)) { failure = refused } else { done += 1 }
                if sent[name] == value { sent[name] = nil }
            }
            if done > 0 { steps.append(done) }
        }
    }

    private func undo() {
        write {
            // The step stays, with what is left of it, until every one of its changes is taken back.
            var left = steps.last ?? 1
            while left > 0 {
                if let refused = await life.changeDesign(.undo) {
                    if !steps.isEmpty { steps[steps.count - 1] = left }
                    return refused
                }
                left -= 1
            }
            _ = steps.popLast()
            return nil
        }
    }

    private func write(_ act: @escaping @MainActor () async -> String?) {
        (isWriting, failure) = (true, nil)
        let previous = lastWrite
        lastWrite = Task {
            await previous?.value
            failure = await act()
            isWriting = false
        }
    }
}

/// The small name over a menu or a selector.
private struct TextFieldName: View {
    let name: String
    init(_ name: String) { self.name = name }

    var body: some View {
        Text(name).font(.line).foregroundStyle(Palette.muted).accessibilityHidden(true)
    }
}

/// One of a long list, in the system's menu, as wide as the page.
private struct TextPickMenu<Choice: Hashable>: View {
    let title: String
    let choices: [(choice: Choice, name: String)]
    let selection: Choice
    let choose: (Choice) -> Void

    var body: some View {
        let name = choices.first { $0.choice == selection }?.name ?? ""
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            TextFieldName(title)
            Menu {
                Picker(title, selection: Binding(get: { selection }, set: choose)) {
                    ForEach(choices, id: \.choice) { Text($0.name).tag($0.choice) }
                }
                .pickerStyle(.inline)
            } label: {
                HStack(spacing: Metrics.Spacing.s) {
                    Text(name).font(.rowTitle).foregroundStyle(Palette.fg)
                        .multilineTextAlignment(.leading)
                    Spacer(minLength: Metrics.Spacing.s)
                    Glyph(.fold, size: Metrics.Spacing.l).foregroundStyle(Palette.muted).rotationEffect(.degrees(180))
                }
                .padding(.horizontal, Metrics.Spacing.l).padding(.vertical, Metrics.Spacing.m)
                .frame(maxWidth: .infinity, minHeight: Metrics.tapTarget)
                .background(Palette.tile, in: .rect(cornerRadius: Metrics.Radius.block))
                .contentShape(.rect)
            }
            .accessibilityLabel(title)
            .accessibilityValue(name)
        }
    }
}

/// A name, the system's slider and the number it is at.
private struct TextSlider: View {
    let title: String
    let value: Double
    let range: ClosedRange<Double>
    var step = 1.0
    var unit = ""
    @Binding var isDragging: Bool
    let release: () -> Void
    let set: (Double) -> Void
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout =
            size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: Metrics.Spacing.xs))
            : AnyLayout(HStackLayout(spacing: Metrics.Spacing.m))
        layout {
            Text(title).font(.bodyStrong).foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
                .frame(width: size.isAccessibilitySize ? nil : Metrics.Settings.sliderName, alignment: .leading)
            Slider(value: position, in: range, onEditingChanged: drag).tint(Palette.fg)
            Text(words).font(.header).monospacedDigit().foregroundStyle(Palette.fg)
                .fixedSize()
                .frame(minWidth: Metrics.Settings.sliderValue, alignment: .trailing)
        }
        .frame(minHeight: Metrics.Settings.row)
        .accessibilityRepresentation {
            Slider(value: position, in: range, step: step) { Text(title) }.accessibilityValue(words)
        }
    }

    private var words: String { "\(Int(value.rounded()))\(unit)" }

    /// Steps by hand: the system draws a mark at each step of a stepped slider.
    private var position: Binding<Double> {
        Binding(
            get: { min(max(value, range.lowerBound), range.upperBound) }, set: { set(($0 / step).rounded() * step) })
    }

    private func drag(_ isDown: Bool) {
        isDragging = isDown
        if !isDown { release() }
    }
}

/// His bubble's own colour in light and in dark, with the system's picker.
private struct BubbleColorPickers: View {
    let colors: BubbleColors
    let set: (BubbleColors) -> Void
    @Environment(\.self) private var environment

    var body: some View {
        VStack(spacing: Metrics.Spacing.zero) {
            picker("In light", \.light)
            picker("In dark", \.dark)
        }
    }

    private func picker(_ title: String, _ side: WritableKeyPath<BubbleColors, String>) -> some View {
        let color = Binding(
            get: { Self.color(colors[keyPath: side]) },
            set: { picked in
                var new = colors
                new[keyPath: side] = hex(picked)
                if new != colors { set(new) }
            })
        return ColorPicker(title, selection: color, supportsOpacity: false)
            .font(.rowTitle).foregroundStyle(Palette.fg)
            .frame(minHeight: Metrics.Settings.row)
    }

    private static func color(_ hex: String) -> Color {
        let value = UInt32(hex.dropFirst(), radix: 16) ?? 0
        return Palette.token(dark: value, light: value)
    }

    private func hex(_ color: Color) -> String {
        let shown = color.resolve(in: environment)
        let parts = [shown.red, shown.green, shown.blue].map { Int((min(max($0, 0), 1) * 255).rounded()) }
        return "#" + parts.map { String(format: "%02X", $0) }.joined()
    }
}

#if DEBUG
    #Preview("Text size and spacing") { TextSizeContent().areaPreview() }
    #Preview("Text size and spacing, one style, dark") {
        TextSizeContent(pick: TextPick(style: "answer.heading2")).areaPreview().preferredColorScheme(.dark)
    }
    #Preview("Text size and spacing, spacing") { TextSizeContent(pick: TextPick(mode: .gaps)).areaPreview() }
    #Preview("Text size and spacing, your bubble") {
        TextSizeContent(pick: TextPick(mode: .bubble)).areaPreview()
            .environment(
                \.designCatalog,
                DesignCatalog.builtIn.changing([
                    TextDesign.color: "#CFE3D4/#1F3A28", TextDesign.position: "center",
                ]))
    }
    #Preview("Text size and spacing, changed, large text") {
        TextSizeContent().areaPreview()
            .environment(\.designCatalog, DesignCatalog.builtIn.changing(["thread.turnGap": "40"]))
            .dynamicTypeSize(.accessibility2)
    }
#endif
