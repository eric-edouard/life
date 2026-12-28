import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Which AI builds the memory: slide to see what each keeps and costs, then use it.
struct MemoryAIPage: View {
    @Environment(LifeStore.self) private var life
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(OutsideThreadDoor.self) private var door
    @State private var picked: SettingValue?
    @State private var change = AISwitch(SettingsMap.memoryAI)
    @State private var modelChange = AISwitch(SettingsMap.openRouterModel)

    var body: some View {
        let view = settings.value
        let setting = view?.setting(SettingsMap.memoryAI)
        let known = setting?.isUnavailable == true ? nil : setting
        PicturePage(title: setting?.label ?? "Memory AI", subtitle: "Which AI builds your memory?") {
            if let known {
                choice(known)
            } else if view != nil {
                Text("Unknown").font(.titleLight).foregroundStyle(Palette.muted)
            } else {
                ReadWait(state: settings[""])
            }
        } picture: {
            if let known { picture(known) }
        } choices: {
            let shownEngine = (picked ?? known?.value)?.text
            let isOpenRouter = shownEngine == "openrouter"
            VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                if let status = view?.aiOverview?.memory.status { SettingsNoteLine(text: status) }
                RemindAgain(ids: ["memoryAI"], about: "When Life can’t learn")
                AISignIn(section: "ai")
                if isOpenRouter, let modelSetting = view?.setting(SettingsMap.openRouterModel) {
                    let catalog = view?.openRouterModels ?? []
                    let currentId = modelSetting.value.text
                    let pause = view?.openRouterPause(for: .memory)
                    let openPicker: (ZoomOrigin) -> Void = { zoom in
                        door.open(
                            .aiSheet(
                                .openRouterModel(
                                    currentId: currentId,
                                    job: .memory,
                                    pausedModelId: pause?.reason == .retention ? pause?.model : nil
                                ) { pickedModel, acceptsRetention in
                                    let nextValue: SettingValue =
                                        pickedModel.isRecommended ? .null : .string(pickedModel.savedId)
                                    modelChange.use(
                                        nextValue, named: pickedModel.name,
                                        acceptsRetention: acceptsRetention, life: life, door: door)
                                }
                            ),
                            zoom: zoom
                        )
                    }
                    if let pause {
                        OpenRouterPauseCard(
                            pause: pause,
                            isBusy: modelChange.isBusy,
                            isDisabled: life.isOutOfReach,
                            onKeepUsing: {
                                modelChange.use(
                                    modelSetting.value, named: pause.name, canUndo: false,
                                    acceptsRetention: pause.model, life: life, door: door)
                            },
                            onChooseAnother: { openPicker(.system) }
                        )
                    }
                    let modelName: String = {
                        if let currentId, !currentId.isEmpty {
                            return catalog.first { $0.id == currentId }?.name ?? currentId
                        }
                        return catalog.first(where: \.isRecommended)?.name ?? "DeepSeek V4.1 Flash"
                    }()
                    SettingsRowButton(
                        title: "Model", detail: modelName, id: AID.settingsRow(modelSetting.key),
                        zooming: { openPicker(.from($0)) }
                    )
                    .disabled(modelChange.isBusy || life.isOutOfReach)
                    AISwitchResult(change: modelChange)
                    if let speed = view?.setting(SettingsMap.openRouterSpeed) {
                        SettingsRowButton(
                            title: speed.label, detail: speed.now, id: AID.settingsRow(speed.key),
                            zooming: { door.openSetting(speed, zoom: .from($0)) })
                    }
                } else if !isOpenRouter, let effort = view?.setting(SettingsMap.memoryEffort) {
                    SettingsRowButton(
                        title: effort.label, detail: effort.now, id: AID.settingsRow(effort.key),
                        zooming: {
                            door.openSetting(effort, zoom: .from($0))
                        })
                }
            }
        }
        .task { await life.refreshSettings() }
    }

    /// The recommended one first; one this app doesn't know, last.
    private static func ordered(_ choices: [Setting.Choice]) -> [(value: SettingValue, title: String)] {
        let first = ["openrouter", "claude", "codex"].compactMap { id in choices.first { $0.value.text == id } }
        return (first + choices.filter { !first.contains($0) }).map { ($0.value, $0.label) }
    }

    private func choice(_ setting: Setting) -> some View {
        let shown = picked ?? setting.value
        let name = setting.words(shown) ?? "Unknown"
        return AIAccountChoice(
            label: setting.label, choices: Self.ordered(setting.choices ?? []), selection: shown,
            now: setting.value, nowName: setting.now, change: change
        ) {
            picked = $0
        } use: {
            change.use(shown, named: name, life: life, door: door) { picked = nil }
        }
    }

    private func picture(_ setting: Setting) -> some View {
        let shown = picked ?? setting.value
        let name = setting.words(shown) ?? "Unknown"
        let retention = settings.value?.openRouterRetention(for: .memory)
        let terms = AccountTerms(shown.text, openRouterRetention: retention)
        return VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
            ExampleFigure(
                caption: "Example",
                spoken: "New messages and notes go to \(name). Data kept: \(terms.dataKept). Price: \(terms.price)."
            ) {
                HandedToAIPicture(
                    words: ["“Dinner with Nadia on Friday”", "“Rent is due”"], product: KnownProduct(id: shown.text),
                    name: name,
                    facts: [("Data kept", terms.dataKept), ("Price", terms.price)])
            }
            if shown.text == "openrouter" {
                let note: String =
                    switch retention {
                    case .nothing: "Recommended: this model keeps no data."
                    case .flagged, .noPromise: "This model may keep a copy of what Life sends."
                    case .unknown, nil: "Couldn’t check whether this model keeps a copy."
                    }
                SettingsNoteLine(text: note)
            }
        }
    }
}

/// The page's one choice, and "Use …" once he slid it off what is in use.
struct AIAccountChoice<Value: Hashable>: View {
    let label: String
    let choices: [(value: Value, title: String)]
    let selection: Value?
    let now: Value?
    let nowName: String
    let change: AISwitch
    let pick: (Value) -> Void
    let use: () -> Void
    @Environment(LifeReachability.self) private var reachability

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            ChoiceSelector(label: label, choices: choices, selection: selection) { value in
                Motion.animate { pick(value) }
            }
            .disabled(change.isBusy)
            if selection != now, let picked = choices.first(where: { $0.value == selection }) {
                ActionPill(isCompact: false, title: "Use \(picked.title)", isBusy: change.isBusy, action: use)
                    .disabled(reachability.isOutOfReach)
                if now != nil { SettingsNoteLine(text: "\(nowName) is in use until then.") }
            }
            AISwitchResult(change: change)
        }
    }
}

/// The sign-ins an AI choice waits for, done on his computer; nothing when none does.
struct AISignIn: View {
    let section: String
    @Environment(ReadStore<SettingsView>.self) private var settings

    var body: some View {
        if let view = settings.value, let words = view.macStepWords {
            let needed = view.macSteps(in: section).filter { $0.status.needsHim || $0.status == .waiting }
            if !needed.isEmpty { MacStepRows(steps: needed, words: words) }
        }
    }
}

#if DEBUG
    #Preview("Normal") { AIPreview.page(.normal) { MemoryAIPage() } }
    #Preview("Unknown") { AIPreview.page(.unknown) { MemoryAIPage() } }
    #Preview("Not read yet") { AIPreview.page(.empty) { MemoryAIPage() } }
#endif
