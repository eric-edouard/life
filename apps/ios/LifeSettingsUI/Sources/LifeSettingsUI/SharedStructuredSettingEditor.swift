import Foundation
import LifeWire
import SwiftUI

/// Cross-platform recursive editor for schema-driven `SettingEditor` values. Edits a local draft; only the parent's
/// Save commits the whole value.
public struct SharedStructuredSettingEditor: View {
    public let editor: SettingEditor
    @Binding public var value: SettingValue
    @Environment(\.settingsTheme) private var theme
    @State private var newKey = ""

    public init(editor: SettingEditor, value: Binding<SettingValue>) {
        self.editor = editor
        self._value = value
    }

    public var body: some View {
        AnyView(content)
    }

    @ViewBuilder private var content: some View {
        switch editor {
        case .text, .number:
            TextField(
                "Value",
                text: Binding(
                    get: { Setting.words(value) ?? "" },
                    set: {
                        if case .number = editor {
                            value = Double($0).map(SettingValue.number) ?? .string($0)
                        } else {
                            value = .string($0)
                        }
                    }
                )
            )
            .textFieldStyle(.roundedBorder)
            .foregroundStyle(theme.fg)

        case .boolean:
            Toggle(
                "On",
                isOn: Binding(
                    get: { value.isOn },
                    set: { value = .bool($0) }
                )
            )
            .tint(theme.on)

        case .choice(let choices):
            Picker(
                "Value",
                selection: Binding(
                    get: { value.text ?? choices.first ?? "" },
                    set: { value = .string($0) }
                )
            ) {
                ForEach(choices, id: \.self) { choice in
                    Text(choice).tag(choice)
                }
            }
            .labelsHidden()
            .pickerStyle(.menu)

        case .object(let fields):
            VStack(alignment: .leading, spacing: 12) {
                ForEach(fields.filter { !$0.editor.isLiteralChoice }, id: \.key) { field in
                    VStack(alignment: .leading, spacing: 6) {
                        Text(field.label)
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(theme.fg)
                        if field.required || parts[field.key] != nil {
                            SharedStructuredSettingEditor(
                                editor: field.editor,
                                value: part(field.key, fallback: field.editor.emptyValue)
                            )
                            if !field.required {
                                Button("Remove", role: .destructive) { put(field.key, nil) }
                                    .buttonStyle(.borderless)
                                    .font(.caption)
                                    .foregroundStyle(theme.flag)
                            }
                        } else {
                            Button("Add") { put(field.key, field.editor.emptyValue) }
                                .buttonStyle(.bordered)
                                .controlSize(.small)
                        }
                    }
                }
            }

        case .map(let keys, let item):
            VStack(alignment: .leading, spacing: 12) {
                ForEach(parts.keys.sorted(), id: \.self) { name in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(name)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(theme.fg)
                            Spacer()
                            Button("Remove", role: .destructive) { put(name, nil) }
                                .buttonStyle(.borderless)
                                .font(.caption)
                                .foregroundStyle(theme.flag)
                        }
                        SharedStructuredSettingEditor(
                            editor: item,
                            value: part(name, fallback: item.emptyValue)
                        )
                    }
                    .padding(10)
                    .background(theme.tile, in: RoundedRectangle(cornerRadius: 8))
                }
                if let keys {
                    let available = keys.filter { parts[$0] == nil }
                    if !available.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            ForEach(available, id: \.self) { name in
                                Button("Add \(name)") { put(name, item.emptyValue) }
                                    .buttonStyle(.bordered)
                                    .controlSize(.small)
                            }
                        }
                    }
                } else {
                    HStack(spacing: 8) {
                        TextField("Name", text: $newKey)
                            .textFieldStyle(.roundedBorder)
                        Button("Add") {
                            let name = newKey.trimmingCharacters(in: .whitespacesAndNewlines)
                            guard !name.isEmpty, parts[name] == nil else { return }
                            put(name, item.emptyValue)
                            newKey = ""
                        }
                        .buttonStyle(.bordered)
                        .disabled(newKey.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    }
                }
            }

        case .list(let item):
            VStack(alignment: .leading, spacing: 10) {
                ForEach(value.items.indices, id: \.self) { index in
                    VStack(alignment: .leading, spacing: 6) {
                        SharedStructuredSettingEditor(
                            editor: item,
                            value: Binding(
                                get: { value.items.indices.contains(index) ? value.items[index] : item.emptyValue },
                                set: {
                                    var items = value.items
                                    guard items.indices.contains(index) else { return }
                                    items[index] = $0
                                    value = .list(items)
                                }
                            )
                        )
                        Button("Remove", role: .destructive) {
                            var items = value.items
                            guard items.indices.contains(index) else { return }
                            items.remove(at: index)
                            value = .list(items)
                        }
                        .buttonStyle(.borderless)
                        .font(.caption)
                        .foregroundStyle(theme.flag)
                    }
                    .padding(10)
                    .background(theme.tile, in: RoundedRectangle(cornerRadius: 8))
                }
                Button("Add") { value = .list(value.items + [item.emptyValue]) }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
            }

        case .union(let variants):
            let index = variants.firstIndex { $0.acceptsVariant(value) } ?? 0
            let labels = variants.map(\.variantLabel)
            VStack(alignment: .leading, spacing: 10) {
                if !labels.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(Array(labels.enumerated()), id: \.offset) { offset, label in
                            let selected = offset == index
                            Button(label) {
                                value = variants[offset].emptyValue
                            }
                            .buttonStyle(.plain)
                            .font(.subheadline.weight(selected ? .semibold : .regular))
                            .foregroundStyle(selected ? theme.fg : theme.muted)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(selected ? theme.tint : theme.tile, in: Capsule())
                        }
                    }
                }
                if variants.indices.contains(index) {
                    SharedStructuredSettingEditor(editor: variants[index], value: $value)
                }
            }

        case .unknown:
            Text("Unavailable")
                .font(.footnote)
                .foregroundStyle(theme.muted)
        }
    }

    private var parts: [String: SettingValue] {
        if case .record(let parts) = value { parts } else { [:] }
    }

    private func put(_ key: String, _ new: SettingValue?) {
        var parts = parts
        parts[key] = new
        value = .record(parts)
    }

    private func part(_ key: String, fallback: SettingValue) -> Binding<SettingValue> {
        Binding(get: { parts[key] ?? fallback }, set: { put(key, $0) })
    }
}
