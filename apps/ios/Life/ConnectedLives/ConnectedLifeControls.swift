import LifeNavigation
import LifeReadState
import LifeUI
import LifeWire
import SwiftUI

/// All he can set about one connected Life, the same in Settings and on the person's page.
struct ConnectedLifeControls: View {
    let life: ConnectedLife
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(PartyBook.self) private var parties
    @Environment(OutsideThreadDoor.self) private var door
    /// His pick, shown at once and held until Life's own read has it.
    @State private var picked: LifeTrust?
    @State private var isPausing = false
    @State private var isSaving = false
    @State private var failure: String?

    var body: some View {
        let trust = picked ?? life.trust
        let isOff = reachability.isOutOfReach
        VStack(spacing: Metrics.Spacing.zero) {
            VStack(spacing: Metrics.Spacing.m) {
                LifePicture(
                    name: life.name, person: life.personRef.flatMap { parties.byRef[$0] },
                    line: life.paused ? .paused : trust == .direct ? .direct : .asks)
                if life.paused {
                    SettingsNoteLine(text: "Life answers nothing from \(life.name)’s Life.")
                    Button("Resume") { pause(false) }
                        .buttonStyle(.pill(.filled, isBusy: isPausing)).disabled(isOff)
                } else {
                    LifeTrustChoice(name: life.name, trust: trust, choose: choose).disabled(isOff)
                }
                SettingsFailure(text: failure).frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.bottom, Metrics.Spacing.s)
            if trust == .direct, !life.paused {
                SettingsRowButton(
                    title: "Instructions",
                    detail: life.instructions.map { "“\($0)”" }
                        ?? "None yet. Life decides, and asks you when unsure.",
                    zooming: { door.open(.settings(.privacySheet(.lifeInstructions(life.id))), zoom: .from($0)) }
                )
                .disabled(isOff)
                .transition(.opacity)
            }
            SettingsRowButton(
                title: "History", detail: "Every question and answer",
                zooming: { door.openSettings(.privacy(.connectedLifeHistory(life.id)), zoom: .from($0)) })
            if !life.paused {
                SettingsRowButton(title: "Pause", detail: "Life answers nothing until you resume") { pause(true) }
                    .disabled(isPausing || isOff)
                    .transition(.opacity)
            }
            SettingsRowButton(title: "Disconnect", detail: "Stops questions both ways") { disconnect() }.disabled(isOff)
            SettingsAside(text: "Never shared, whatever you choose: passwords, codes and payment details.")
        }
        .motion(Motion.standard, value: trust)
        .motion(Motion.standard, value: life)
    }

    private func choose(_ trust: LifeTrust) {
        guard trust != (picked ?? life.trust) else { return }
        (picked, failure) = (trust, nil)
        guard !isSaving else { return }
        isSaving = true
        Task {
            // One at a time: a second tap while the first is on its way is sent after it, never beside it.
            var sent: LifeTrust?
            while let next = picked, next != sent {
                sent = next
                failure = await actions.changeConnectedLife(.trust(life, next))
                if failure != nil { break }
            }
            (picked, isSaving) = (nil, false)
        }
    }

    private func pause(_ pauses: Bool) {
        guard !isPausing else { return }
        (isPausing, failure) = (true, nil)
        Task {
            failure = await actions.changeConnectedLife(.pause(life, pauses))
            isPausing = false
        }
    }

    private func disconnect() {
        door.open(
            .confirm(
                .init(
                    title: "Disconnect from \(life.name)?",
                    message:
                        "Questions stop now, both ways. Answers already given stay with each of you. To connect again you need a new invite.",
                    action: "Disconnect", isDestructive: true
                ) {
                    Task { failure = await actions.changeConnectedLife(.disconnect(life)) }
                }), zoom: .system)
    }
}

/// Whether Life asks him first, with what that means. Both meanings keep their room, so a new pick moves nothing.
struct LifeTrustChoice: View {
    let name: String
    let trust: LifeTrust
    let choose: (LifeTrust) -> Void

    private static let both = [LifeTrust.askFirst, .direct]

    var body: some View {
        VStack(spacing: Metrics.Spacing.m) {
            ChoiceSelector(
                label: "When \(name)’s Life asks", choices: Self.both.map { ($0, $0.name) },
                selection: trust == .unknown ? nil : trust, choose: choose)
            ZStack(alignment: .top) {
                ForEach(Self.both, id: \.self) { one in
                    SettingsNoteLine(text: one.words(name))
                        .opacity(one == trust ? 1 : 0)
                        .accessibilityHidden(one != trust)
                }
            }
            .motion(Motion.standard, value: trust)
        }
    }
}

/// On the person's own page: their connected Life, or the way to connect it.
struct PersonLifeSection: View {
    let party: Party
    @Environment(LifeReachability.self) private var reachability
    @Environment(LifeSettingsActions.self) private var actions
    @Environment(ReadStore<ConnectedLives>.self) private var lives
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        ZStack(alignment: .topLeading) {
            if let read = lives.value {
                if let life = read.life(of: party.ref) {
                    VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
                        MatterSectionHeading("\(life.name)’s Life")
                        ConnectedLifeControls(life: life)
                    }
                    .transition(.opacity)
                } else {
                    SettingsRowButton(
                        title: "Connect your Lives", detail: "Theirs and yours can ask each other questions",
                        id: AID.lifeInvite,
                        zooming: {
                            door.open(.settings(.privacySheet(.connectLife(party, hasCode: false))), zoom: .from($0))
                        }
                    )
                    .disabled(reachability.isOutOfReach)
                    .transition(.opacity)
                }
            }
        }
        .motion(Motion.standard, value: lives.value?.life(of: party.ref) != nil)
        .task { await actions.refreshConnectedLives() }
    }
}
