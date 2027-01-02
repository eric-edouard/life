import LifeNavigation
import LifeOnboarding
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// Connecting someone's Life with his, from either end: an invite they scan or paste, or theirs on this phone. The
/// invite lives in this view alone, and goes with it.
struct ConnectLifeSheet: View {
    /// Whose page he came from; nil: he says who.
    let person: Party?
    let hasCode: Bool
    let close: () -> Void

    private enum Step: Hashable {
        case promise, who, invite, enter, confirm, choice
        case connected(String)
    }
    private struct Watch: Equatable {
        let ends: Date?
        let isActive: Bool
    }

    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(ReadStore<ConnectedLives>.self) private var lives
    @Environment(ReadStore<SettingsView>.self) private var settings
    @Environment(ReadStore<PeopleList>.self) private var people
    @Environment(\.scenePhase) private var scenePhase
    @State private var step: Step
    /// Whom he picked, and their name when Life has no page for them.
    @State private var picked: Party?
    @State private var name: String?
    @State private var ownName = ""
    @State private var invite: ConnectedLifeInvite?
    @State private var hasRunOut = false
    /// When each Life was connected as the invite was made: a new or changed one is who used it.
    @State private var before: [String: Date] = [:]
    @State private var token = ""
    @State private var trust = LifeTrust.askFirst
    @State private var rule = ""
    @State private var isBusy = false
    @State private var failure: String?

    init(person: Party?, hasCode: Bool, close: @escaping () -> Void) {
        (self.person, self.hasCode, self.close) = (person, hasCode, close)
        _step = State(initialValue: hasCode ? .enter : .promise)
        _picked = State(initialValue: person)
        _name = State(initialValue: person?.name)
    }

    var body: some View {
        content
            .faces(step)
            .sheetScroll { SheetHeader(close: close) }
            .fittedSheet(expands: step == .who || step == .choice)
            .task {
                async let people: Void = actions.refreshPeople()
                async let settings: Void = settings.value == nil ? actions.refreshSettings() : ()
                _ = await (people, settings)
            }
            .task(id: Watch(ends: invite?.expiresAt, isActive: scenePhase == .active)) {
                if scenePhase == .active { await watch() }
            }
    }

    @ViewBuilder private var content: some View {
        switch step {
        case .promise: promise
        case .who:
            LifePersonPicker(suggested: inviter) { party in
                (picked, name) = (party, party.name)
                whoIsKnown()
            } create: { typed in
                (picked, name) = (nil, typed)
                whoIsKnown()
            }
        case .invite: inviteStage
        case .enter: LifeInviteEntry { accept($0) }
        case .confirm: confirm
        case .choice: choice
        case .connected(let name): connected(name)
        }
    }

    // MARK: Inviting

    private var promise: some View {
        SetupStage(
            title: "Connect with \(name ?? "someone")", lead: "Their Life and yours can ask each other questions.",
            failure: failure, button: "Make an invite", isBusy: isBusy, canAct: canName, id: AID.lifeNext,
            act: { if name == nil { go(.who) } else { makeInvite() } },
            others: [SetupChoice(words: "I have a code") { go(.enter) }],
            picture: { LifePicture(name: name, person: picked, line: .connecting(.apart)) },
            extra: {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    point("You choose what yours answers", "It asks you first until you change that.")
                    point("You can read every answer", "In History, any time.")
                    point("Nobody opens your Life", "Not your chats, your voice or your memory.")
                    point("Stop whenever you like", "Pause or disconnect in one tap.")
                    ownNameField
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            })
    }

    private func point(_ title: String, _ detail: String) -> some View {
        HStack(alignment: .top, spacing: Metrics.Spacing.m) {
            Glyph(.tick, size: 18).foregroundStyle(Palette.fg).accessibilityHidden(true)
            SettingsRowWords(title: title, detail: detail, isFlagged: false)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var inviteStage: some View {
        if let invite, !hasRunOut {
            VStack(spacing: Metrics.Spacing.l) {
                SetupStage(
                    title: "Invite \(name ?? "someone")", lead: "They scan this in Life, or paste what you send.",
                    failure: failure, button: nil, id: AID.lifeNext, act: {},
                    picture: { LifePicture(name: name, person: picked, line: .connecting(.trying)) })
                QRImage(text: invite.token)
                    .frame(width: Metrics.Settings.lifeCode, height: Metrics.Settings.lifeCode)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Invite code to scan")
                    .privacySensitive()
                InviteCountdown(ends: invite.expiresAt, now: reachability.now)
                    .frame(width: Metrics.Settings.lifeCode)
                HStack(spacing: Metrics.Spacing.s) {
                    ShareLink("Send it", item: Self.message(invite.token)).buttonStyle(.pill(.filled))
                    CopyButton(text: invite.token, label: "Copy invite", expiresAt: invite.expiresAt)
                }
                SettingsNoteLine(text: "Works once, for 5 minutes. This page notices when it’s used.")
            }
            .frame(maxWidth: .infinity)
        } else {
            SetupStage(
                title: "The code ran out", lead: "Nothing was connected. Codes work for 5 minutes.", failure: failure,
                button: "Get a new code", isBusy: isBusy, id: AID.lifeNext, act: makeInvite,
                picture: { LifePicture(name: name, person: picked, line: .connecting(.apart)) })
        }
    }

    private static func message(_ token: String) -> String {
        "Connect your Life with mine. In Life, open Settings, Privacy, Connected Lives, tap “I have a code” and paste this:\n\n\(token)"
    }

    // MARK: Joining

    private var inviter: String? { ConnectedLifeInvite.inviter(of: token) }

    private var confirm: some View {
        SetupStage(
            title: "Is this your \(name ?? "")?", lead: "This invite is from \(inviter ?? "")’s Life.",
            button: "Yes, that’s \(name ?? "")", id: AID.lifeNext, act: { go(.choice) },
            others: [SetupChoice(words: "Someone else") { go(.who) }],
            picture: { LifePicture(name: name, person: picked, line: .connecting(.apart)) })
    }

    private var choice: some View {
        let who = name ?? inviter ?? ""
        return SetupStage(
            title: "When \(who)’s Life asks", lead: "You can change this any time.", failure: failure,
            button: "Connect", isBusy: isBusy, canAct: canName, id: AID.lifeNext, act: join,
            picture: { LifePicture(name: who, person: picked, line: trust == .direct ? .direct : .asks) },
            extra: {
                VStack(spacing: Metrics.Spacing.l) {
                    LifeTrustChoice(name: who, trust: trust) { trust = $0 }
                    if trust == .direct {
                        LifeWordsField(
                            prompt: "Anything to keep back? Say it here.", label: "Instructions", text: $rule,
                            recoveryTarget: "life-instructions:new"
                        )
                        .transition(.opacity)
                    }
                    ownNameField
                }
                .motion(Motion.standard, value: trust)
            })
    }

    private func connected(_ name: String) -> some View {
        SetupStage(
            title: "Connected", lead: "Try asking: “When is \(name) free on Sunday?”", button: "Done",
            id: AID.lifeNext, act: close,
            picture: { LifePicture(name: name, person: picked, line: .connecting(.joined)) })
    }

    // MARK: His own name, as they will see it

    /// Asked only when Life doesn't have it.
    @ViewBuilder private var ownNameField: some View {
        if let view = settings.value, view.profile?.called?.isEmpty != false {
            SignInField(prompt: "Your name, as they will see it", text: $ownName, content: .name)
        }
    }

    private var sentName: String {
        settings.value?.profile?.called.flatMap { $0.isEmpty ? nil : $0 }
            ?? ownName.trimmingCharacters(in: .whitespacesAndNewlines)
    }
    private var canName: Bool { !sentName.isEmpty && !reachability.isOutOfReach }

    // MARK: Steps

    private func go(_ next: Step) {
        failure = nil
        Motion.animate { step = next }
    }

    private func whoIsKnown() {
        if token.isEmpty { makeInvite() } else { go(.choice) }
    }

    private func accept(_ read: String) {
        token = read
        // His pick, else who the invite's name most likely is.
        if picked == nil, let inviter { picked = people.value?.party(named: inviter) }
        name = picked?.name
        go(name == nil ? .who : .confirm)
    }

    private func makeInvite() {
        guard !isBusy else { return }
        (isBusy, failure) = (true, nil)
        Task {
            defer { isBusy = false }
            await actions.refreshConnectedLives()
            guard let read = lives.value else {
                go(.promise)
                failure = "Your computer didn’t answer. Try again."
                return
            }
            before = Dictionary(read.peers.map { ($0.id, $0.pairedAt) }) { $1 }
            let made = await actions.inviteLife(.invite(name: sentName, person: picked?.ref))
            guard let new = made.invite else {
                // Picking who leads here too: back where the button and the reason both show.
                Motion.animate { if step == .who { step = .promise } }
                failure = made.failure
                return
            }
            (invite, hasRunOut) = (new, false)
            go(.invite)
        }
    }

    /// Reads again while the invite waits: he may be in another app meanwhile, so coming back reads at once.
    private func watch() async {
        while !Task.isCancelled, let ends = invite?.expiresAt, step == .invite, !hasRunOut {
            await actions.refreshConnectedLives()
            if let joined = lives.value?.peers.first(where: { before[$0.id] != $0.pairedAt }) {
                finish(joined.name)
                return
            }
            let left = ends.timeIntervalSince(reachability.now())
            guard left > 0 else {
                Motion.animate { hasRunOut = true }
                return
            }
            do { try await Task.sleep(for: .seconds(min(3, max(1, left)))) } catch { return }
        }
    }

    private func join() {
        guard !isBusy else { return }
        (isBusy, failure) = (true, nil)
        Task {
            let said = trust == .direct ? rule.trimmingCharacters(in: .whitespacesAndNewlines) : ""
            failure = await actions.changeConnectedLife(
                .join(token, name: sentName, person: picked?.ref, trust: trust, rule: said))
            isBusy = false
            if failure == nil { finish(name ?? inviter ?? "") }
        }
    }

    private func finish(_ name: String) {
        Haptics.play(.success)
        go(.connected(name))
    }
}

/// How long an invite still works, as a bar that shrinks.
private struct InviteCountdown: View {
    let ends: Date
    let now: () -> Date

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { _ in
            let share = min(1, max(0, ends.timeIntervalSince(now()) / ConnectedLifeInvite.seconds))
            RoundedRectangle(cornerRadius: Metrics.Spacing.xs / 2).fill(Palette.fg)
                .scaleEffect(x: share, anchor: .leading)
                .motion(.linear(duration: 1), value: share)
        }
        .frame(height: Metrics.Spacing.xs)
        .accessibilityHidden(true)
    }
}

/// Someone else's invite: scanned, or pasted.
private struct LifeInviteEntry: View {
    let accept: (String) -> Void
    @State private var isScanning = false
    @State private var camera = ScannerCamera()
    @State private var refusal: String?

    var body: some View {
        VStack(spacing: Metrics.Spacing.l) {
            if isScanning {
                InlineQRPreview(isActive: true, onCode: read)
                    .aspectRatio(1, contentMode: .fit)
                    .clipShape(.rect(cornerRadius: Metrics.Radius.sheet, style: .continuous))
                    .transition(.opacity)
            }
            SetupStage(
                title: "Use their code", lead: "Ask them to open an invite in Life, then scan it or paste it here.",
                // Above the buttons: the sheet grows upward from its foot, so neither moves.
                failure: refusal ?? camera.refusal,
                button: isScanning || !InlineQRPreview.isAvailable ? nil : camera.title("Scan the code"),
                buttonAlsoSays: camera.titles("Scan the code"),
                id: AID.lifeNext, act: scan,
                picture: { if !isScanning { LifePicture(name: nil, line: .connecting(.apart)) } })
            PasteKey(isLarge: true, onPaste: read)
        }
        .frame(maxWidth: .infinity)
        .resumesScan(camera, start: startScanning)
        .motion(Motion.standard, value: isScanning)
    }

    private func scan() {
        refusal = nil
        camera.tap(start: startScanning)
    }

    private func startScanning() { (isScanning, refusal) = (true, nil) }

    private func read(_ text: String) {
        guard let token = ConnectedLifeInvite.token(in: text), ConnectedLifeInvite.inviter(of: token) != nil else {
            refusal = "That isn’t an invite from Life."
            return
        }
        isScanning = false
        accept(token)
    }
}

/// Who the other Life belongs to: his people, or a new name.
private struct LifePersonPicker: View {
    /// The invite's own name, offered when nobody of his has it.
    let suggested: String?
    let pick: (Party) -> Void
    let create: (String) -> Void
    @Environment(ReadStore<PeopleList>.self) private var people
    @State private var query = ""

    var body: some View {
        let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let found = found(words)
        let offered = words.isEmpty ? suggested : words
        let isListed = found.contains { $0.name.localizedCaseInsensitiveCompare(offered ?? "") == .orderedSame }
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            Text("Who is it?").font(.settingsFigure).foregroundStyle(Palette.fg).accessibilityAddTraits(.isHeader)
            SignInField(prompt: "Search or type a name", text: $query, content: .name)
            PersonPickList(suggested: [], others: found, newName: isListed ? nil : offered, pick: pick, create: create)
        }
    }

    private func found(_ words: String) -> [Party] {
        var seen = Set<String>()
        return (people.value?.sections(kind: .people, query: words).flatMap(\.rows).map(\.party) ?? [])
            .filter { !$0.isOwner && seen.insert($0.ref).inserted }
    }
}

/// A field for his own words about what a Life may say.
private struct LifeWordsField: View {
    let prompt: String
    let label: String
    @Binding var text: String
    var recoveryTarget: String? = nil

    var body: some View {
        DictationField(
            prompt: prompt, label: label, text: $text, axis: .vertical, recoveryTarget: recoveryTarget
        )
        .font(.titleLight).foregroundStyle(Palette.fg)
        .padding(.horizontal, Metrics.Spacing.content).padding(.vertical, Metrics.Spacing.s)
        .frame(minHeight: Metrics.Settings.words, alignment: .top)
        .background(Palette.tint, in: .rect(cornerRadius: Metrics.Radius.block))
    }
}

/// His instructions for one Life's questions.
struct LifeInstructionsSheet: View {
    let id: String
    let close: () -> Void
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(ReadStore<ConnectedLives>.self) private var lives
    /// Nil until he types: the field shows what Life holds.
    @State private var typed: String?
    @State private var isSaving = false
    @State private var failure: String?

    /// The longest Life keeps (`rule`, `peer-store.ts`).
    private static let longest = 1000

    var body: some View {
        let life = lives.value?[id]
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if let life {
                Text("For questions from \(life.name)’s Life.").font(.titleLight).foregroundStyle(Palette.muted)
                LifeWordsField(
                    prompt: "What may Life say, and what stays with you?", label: "Instructions",
                    text: Binding {
                        typed ?? life.rule ?? ""
                    } set: {
                        typed = $0
                    },
                    recoveryTarget: "life-instructions:\(life.id)")
                SettingsNoteLine(text: "When Life is unsure, it asks you first.")
            }
            SettingsFailure(text: failure)
        }
        .disabled(isSaving)
        .sheetScroll {
            SheetHeader(title: "Instructions", close: close)
        } buttons: {
            Button("Save") { if let life { save(life) } }
                .buttonStyle(.pill(.filled, isBusy: isSaving))
                .disabled(life == nil || reachability.isOutOfReach)
                .accessibilityIdentifier(AID.lifeInstructionsSave)
        }
        .fittedSheet()
    }

    private func save(_ life: ConnectedLife) {
        let said = (typed ?? life.rule ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard said != life.rule ?? "" else {
            close()
            return
        }
        guard said.count <= Self.longest else {
            failure = "That’s too long. Keep it under \(Self.longest) letters."
            return
        }
        (isSaving, failure) = (true, nil)
        Task {
            failure = await actions.changeConnectedLife(.trust(life, life.trust, rule: said))
            isSaving = false
            if failure == nil { close() }
        }
    }
}

#if DEBUG
    #Preview("Connect with someone") {
        PrivacyPreview { ConnectLifeSheet(person: nil, hasCode: false) { /* made up */  } }
    }
    #Preview("Use their code, dark") {
        PrivacyPreview { ConnectLifeSheet(person: nil, hasCode: true) { /* made up */  } }.preferredColorScheme(.dark)
    }
    #Preview("Instructions") { PrivacyPreview { LifeInstructionsSheet(id: PrivacySample.maya) { /* made up */  } } }
#endif
