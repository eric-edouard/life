import LifeNavigation
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// What a sheet for his own words is about: an exception to when Life notifies him, or an instruction on how it works.
struct OwnWords {
    /// The line as it was opened; nil adds one.
    var line: Instruction?
    /// The matter or chat a new one holds on; nil is everything.
    var scope: InstructionScope?

    var title: String {
        guard let line else { return scope == nil ? "Add instruction" : "Add rule" }
        return line.isException ? "Exception" : "Instruction"
    }
}

/// His own words, read and changed as he says them: no type, date or person to pick. Life shows how it understood them.
struct OwnWordsSheet: View {
    let own: OwnWords
    let close: () -> Void
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var settingsActions
    @Environment(LifeThread.self) private var thread
    @Environment(OutsideThreadDoor.self) private var door
    @State private var words: String
    @State private var failure: String?
    @State private var isSaving = false
    @FocusState private var isWriting: Bool

    init(own: OwnWords, close: @escaping () -> Void) {
        (self.own, self.close) = (own, close)
        _words = State(initialValue: own.line?.ownWords ?? "")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let status = own.line?.status(at: reachability.now()) ?? own.scope?.name {
                Text(status).font(.rowTitle).foregroundStyle(Palette.fg)
            }
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text("In your words").font(.line).foregroundStyle(Palette.muted)
                DictationField(
                    prompt: "Say it any way you like", label: "In your words", text: $words, axis: .vertical,
                    focused: $isWriting
                )
                .font(.titleLight).foregroundStyle(Palette.fg)
                .padding(.horizontal, Metrics.Spacing.content).padding(.vertical, Metrics.Spacing.s)
                .frame(minHeight: Metrics.Settings.words, alignment: .top)
                .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
            }
            if let line = own.line, let understood = line.understood ?? (line.text == line.ownWords ? nil : line.text) {
                VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                    Text("How Life understands it").font(.rowTitle).foregroundStyle(Palette.fg)
                    Text(understood).font(.titleLight).foregroundStyle(Palette.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            SettingsFailure(text: failure)
        }
        .disabled(isSaving)
        .sheetScroll {
            SheetHeader(title: own.title, close: close)
        } buttons: {
            VStack(spacing: Metrics.Spacing.s) {
                Button("Save", action: save).buttonStyle(.pill(.filled, isBusy: isSaving))
                    .accessibilityIdentifier(AID.wordsSave)
                if let line = own.line {
                    Button("Remove") { remove(line) }.buttonStyle(.pill(.quiet)).disabled(isSaving)
                        .accessibilityIdentifier(AID.wordsRemove)
                }
            }
            .disabled(reachability.isOutOfReach)
        }
        .fittedSheet()
        .onAppear { isWriting = own.line == nil }
    }

    private func save() {
        let said = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !said.isEmpty else {
            failure = "Say what you want first."
            return
        }
        guard said != own.line?.ownWords else {
            close()
            return
        }
        if let line = own.line, line.effect != nil {
            // Its effect was read from the old words, so only Life can say what the new ones do.
            let screen = MainSessionScreen(
                open: "settings/\(line.isException ? "interruptions" : "automation")", tab: "settings")
            guard thread.ask("Change “\(line.ownWords)” to “\(said)”", screen: screen) != nil else { return }
            thread.scroll.go(.bottom)
            door.closeAll(in: .life)
            return
        }
        // New words may mean another time: the old end never carries over.
        let request = InstructionRequest(
            scope: own.scope?.scope ?? own.line?.scope ?? "everything",
            about: own.line?.about ?? own.scope?.scope ?? "all", text: said, said: said, effect: nil,
            until: nil, replaces: own.line?.id)
        perform { await settingsActions.applyOwnerInstruction(request) }
    }

    private func remove(_ line: Instruction) {
        door.open(
            .confirm(
                .init(
                    title: "Remove this?", message: "“\(line.ownWords)”", action: "Remove", isDestructive: true
                ) {
                    perform { await settingsActions.deleteInstruction(line.id, said: line.text) }
                }), zoom: .system)
    }

    private func perform(_ action: @escaping @MainActor () async -> String?) {
        guard !isSaving else { return }
        (isSaving, failure) = (true, nil)
        Task {
            failure = await action()
            isSaving = false
            if failure == nil { close() }
        }
    }
}

extension Instruction {
    /// What he said, or Life's wording when his was not kept.
    var ownWords: String { said.isEmpty ? text : said }

    /// Whether it applies now or ended, where, and until when: only what Life knows.
    func status(at now: Date) -> String? {
        let end = until.flatMap { $0 > now ? $0 : nil }.map {
            "Until \($0.formatted(.dateTime.day().month().hour().minute()))"
        }
        let place = isAll ? nil : name.map { "About \($0)" }
        let parts = [standing(at: now), place, end].compactMap(\.self)
        return parts.isEmpty ? nil : parts.joined(separator: ". ")
    }
}

/// His lines of one kind, newest first, with a way to add one.
struct OwnWordsList: View {
    let title: String
    let addTitle: String
    let addID: String
    let empty: String
    let lines: [Instruction]
    /// What an exception did, said in place of its status.
    var detail: (Instruction) -> String? = { _ in nil }
    let add: () -> Void
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(LifeReachability.self) private var reachability
    @Environment(\.dynamicTypeSize) private var size
    @State private var showsAll = false

    private static let shown = 3

    var body: some View {
        let isLong = lines.count > Self.shown + 1
        VStack(alignment: .leading, spacing: Metrics.Spacing.zero) {
            let head =
                size.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) : AnyLayout(HStackLayout())
            head {
                Text(title).font(.rowTitle).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
                    .frame(maxWidth: .infinity, alignment: .leading)
                GlassKey(title: addTitle, mark: .plus, isDisabled: reachability.isOutOfReach, action: add)
                    .accessibilityIdentifier(addID)
            }
            if lines.isEmpty {
                Text(empty).font(.line).foregroundStyle(Palette.muted).padding(.vertical, Metrics.Spacing.m)
                    .fixedSize(horizontal: false, vertical: true)
            }
            ForEach(isLong && !showsAll ? Array(lines.prefix(Self.shown)) : lines) { line in
                SettingsRowButton(
                    title: "“\(line.ownWords)”", detail: detail(line) ?? line.status(at: reachability.now()),
                    id: AID.settingsWords(line.id),
                    zooming: {
                        door.open(.ownWords(OwnWords(line: line)), zoom: .from($0))
                    })
            }
            if isLong, !showsAll {
                Button("Show all \(lines.count)") { Motion.animate { showsAll = true } }
                    .font(.lineStrong).foregroundStyle(Palette.fg).underline()
                    .frame(minHeight: Metrics.tapTarget).contentShape(.rect)
                    .buttonStyle(.plain)
            }
        }
    }
}
