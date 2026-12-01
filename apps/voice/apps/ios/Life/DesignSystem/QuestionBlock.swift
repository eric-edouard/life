import SwiftUI

/// A question inside Life's answer: its answers as equal pills side by side, the likelier one filled, on the right
/// (owner, 24 Nov 2026). Rendered through Life's A2UI v1.0 catalog; at the largest Dynamic Type sizes they stack.
struct QuestionBlock: View {
    let answers: [String]
    var recommended: String?
    var say: (String) -> Void = { _ in }
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let perRow = size.isAccessibilitySize ? 1 : 2
        CatalogComponent.surface(
            id: "question",
            payload: Self.payload(answers: answers, recommended: recommended, perRow: perRow)
        ) { eventName, context in
            guard eventName == "answer", let text = context["text"] else { return }
            say(text)
        }
    }

    private static func payload(answers: [String], recommended: String?, perRow: Int) -> String {
        let ordered = answers.filter { $0 != recommended } + answers.filter { $0 == recommended }
        var components: [[String: Any]] = []
        var rowIDs: [String] = []
        let step = max(1, perRow)
        for rowIndex in stride(from: 0, to: ordered.count, by: step) {
            let rowID = "row_\(rowIndex)"
            rowIDs.append(rowID)
            let slice = Array(ordered[rowIndex..<min(rowIndex + step, ordered.count)])
            var buttonIDs: [String] = []
            for (offset, answer) in slice.enumerated() {
                let idx = rowIndex + offset
                let btnID = "btn_\(idx)"
                let lblID = "lbl_\(idx)"
                buttonIDs.append(btnID)
                components.append(["id": lblID, "component": "Text", "text": answer, "role": "strong"])
                components.append([
                    "id": btnID,
                    "component": "Button",
                    "variant": answer == recommended ? "primary" : "default",
                    "weight": 1,
                    "child": lblID,
                    "action": ["event": ["name": "answer", "context": ["text": answer]]],
                ])
            }
            components.append(["id": rowID, "component": "Row", "align": "stretch", "gap": "s", "children": buttonIDs])
        }
        components.insert(
            ["id": "root", "component": "Column", "align": "stretch", "gap": "s", "children": rowIDs], at: 0)
        let envelope: [String: Any] = [
            "version": "1.0",
            "createSurface": [
                "surfaceId": "question",
                "catalogId": LifeA2UICatalog.id,
                "components": components,
            ],
        ]
        guard let encoded = try? JSONSerialization.data(withJSONObject: envelope, options: [.sortedKeys]) else {
            return "{}"
        }
        return String(decoding: encoded, as: UTF8.self)
    }
}
