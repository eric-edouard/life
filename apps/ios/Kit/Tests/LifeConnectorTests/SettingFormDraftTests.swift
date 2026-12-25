import LifeWire
import Testing

@Test internal func structuredFormSavePreservesConcurrentChangesMadeElsewhere() {
    // Form opens with two device names; user edits only "phone" while an agent concurrently edits "mac" and adds "ipad".
    let initial = SettingValue.record([
        "phone": .string("Old Phone"),
        "mac": .string("Old Mac"),
    ])
    var form = SettingFormDraft(server: initial, empty: .record([:]))
    form.draft = form.draft.with(part: "phone", .string("My iPhone"))

    let transform = form.saveTransform(empty: .record([:]))

    // Fresh read from Life reflects the concurrent change made elsewhere.
    let freshFromLife = SettingValue.record([
        "phone": .string("Old Phone"),
        "mac": .string("Mac Studio"),
        "ipad": .string("iPad Pro"),
    ])
    let saved = transform(freshFromLife)
    #expect(
        saved
            == .record([
                "phone": .string("My iPhone"),
                "mac": .string("Mac Studio"),
                "ipad": .string("iPad Pro"),
            ])
    )
}

@Test internal func structuredFormPreservesTextTypedWhileSaveIsInFlight() {
    let initial = SettingValue.record([
        "phone": .string("Old Phone"),
        "mac": .string("Old Mac"),
    ])
    var form = SettingFormDraft(server: initial, empty: .record([:]))
    form.draft = form.draft.with(part: "phone", .string("My iPhone"))

    // User taps Save.
    let transform = form.saveTransform(empty: .record([:]))

    // While Save is in flight, user keeps typing in "phone".
    form.draft = form.draft.with(part: "phone", .string("My iPhone 18"))

    // Save lands with the snapshot value + an external change to "mac".
    let serverAfterSave = transform(
        .record([
            "phone": .string("Old Phone"),
            "mac": .string("Mac Studio"),
        ])
    )
    form.receiveServer(serverAfterSave, empty: .record([:]))

    // In-flight typing in "phone" stays intact; untouched "mac" adopts the server's new value.
    #expect(
        form.draft
            == .record([
                "phone": .string("My iPhone 18"),
                "mac": .string("Mac Studio"),
            ])
    )
    #expect(form.base == serverAfterSave)
}

@Test internal func structuredFormAppliesNestedFieldEditsAndRemovalsCleanly() {
    // AI-by-project style nested records: editing one nested key preserves sibling nested keys changed elsewhere.
    let initial = SettingValue.record([
        "life": .record(["model": .string("a"), "effort": .string("low")]),
        "other": .record(["model": .string("b")]),
    ])
    var form = SettingFormDraft(server: initial, empty: .record([:]))
    form.draft = .record([
        "life": .record(["model": .string("c"), "effort": .string("low")])
    ])

    let fresh = SettingValue.record([
        "life": .record(["model": .string("a"), "effort": .string("high")]),
        "other": .record(["model": .string("b")]),
        "newProject": .record(["model": .string("d")]),
    ])
    let saved = form.saveTransform(empty: .record([:]))(fresh)
    #expect(
        saved
            == .record([
                "life": .record(["model": .string("c"), "effort": .string("high")]),
                "newProject": .record(["model": .string("d")]),
            ])
    )
}
