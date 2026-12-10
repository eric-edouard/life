import LifeWire
import LifeUI
import SwiftUI

/// Fields from Life's schema, editing one draft. Only its parent's Save writes the whole value.
struct StructuredSettingEditor: View {
    let editor: SettingEditor
    @Binding var value: SettingValue
    @State private var key = ""

    var body: some View {
        AnyView(content)
    }

    @ViewBuilder private var content: some View {
        switch editor {
        case .text, .number:
            Field(
                prompt: "Value",
                text: Binding(
                    get: { Setting.words(value) ?? "" },
                    set: {
                        if case .number = editor {
                            value = Double($0).map(SettingValue.number) ?? .string($0)
                        } else {
                            value = .string($0)
                        }
                    }))
        case .boolean:
            RowSwitch(title: GlanceCopy.on, isOn: value.isOn) { value = .bool($0) }
        case .choice(let choices):
            RowMenu(title: "Value", choices: choices.map { ($0, $0) }, selection: value.text ?? choices.first ?? "") {
                value = .string($0)
            }
        case .object(let fields):
            ForEach(fields.filter { !$0.editor.isLiteralChoice }, id: \.key) { field in
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text(field.label).font(.rowTitle).foregroundStyle(Palette.fg)
                    if field.required || parts[field.key] != nil {
                        StructuredSettingEditor(
                            editor: field.editor, value: part(field.key, fallback: field.editor.emptyValue))
                        if !field.required { RowButton(title: GlanceCopy.remove) { put(field.key, nil) } }
                    } else {
                        RowButton(title: GlanceCopy.add) { put(field.key, field.editor.emptyValue) }
                    }
                }
            }
        case .map(let keys, let item):
            ForEach(parts.keys.sorted(), id: \.self) { name in
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text(name).font(.rowTitle)
                    StructuredSettingEditor(editor: item, value: part(name, fallback: item.emptyValue))
                    RowButton(title: GlanceCopy.remove) { put(name, nil) }
                }
            }
            if let keys {
                ForEach(keys.filter { parts[$0] == nil }, id: \.self) { name in
                    RowButton(title: "Add \(name)") { put(name, item.emptyValue) }
                }
            } else {
                Field(prompt: "Name", text: $key)
                RowButton(title: GlanceCopy.add) {
                    let name = key.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !name.isEmpty, parts[name] == nil else { return }
                    put(name, item.emptyValue)
                    key = ""
                }
            }
        case .list(let item):
            ForEach(value.items.indices, id: \.self) { index in
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    StructuredSettingEditor(
                        editor: item,
                        value: Binding(
                            get: { value.items.indices.contains(index) ? value.items[index] : item.emptyValue },
                            set: {
                                var items = value.items
                                guard items.indices.contains(index) else { return }
                                items[index] = $0
                                value = .list(items)
                            }))
                    RowButton(title: GlanceCopy.remove) {
                        var items = value.items
                        guard items.indices.contains(index) else { return }
                        items.remove(at: index)
                        value = .list(items)
                    }
                }
            }
            RowButton(title: GlanceCopy.add) { value = .list(value.items + [item.emptyValue]) }
        case .union(let variants):
            let index = variants.firstIndex { $0.acceptsVariant(value) } ?? 0
            let labels = variants.map(\.variantLabel)
            ChoicePills(
                choices: labels,
                selection: Binding(
                    get: { labels.indices.contains(index) ? labels[index] : "" },
                    set: { picked in
                        if let selected = labels.firstIndex(of: picked) { value = variants[selected].emptyValue }
                    }))
            if variants.indices.contains(index) { StructuredSettingEditor(editor: variants[index], value: $value) }
        case .unknown:
            Text(GlanceCopy.unavailable).font(.line).foregroundStyle(Palette.muted)
        }
    }

    private var parts: [String: SettingValue] { if case .record(let parts) = value { parts } else { [:] } }
    private func put(_ key: String, _ new: SettingValue?) {
        var parts = parts
        parts[key] = new
        value = .record(parts)
    }
    private func part(_ key: String, fallback: SettingValue) -> Binding<SettingValue> {
        Binding(get: { parts[key] ?? fallback }, set: { put(key, $0) })
    }
}
