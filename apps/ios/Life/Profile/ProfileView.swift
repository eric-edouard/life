import LifeReadState
import LifeThreadState
import LifeWire
import LifeUI
import SwiftUI

/// What opens inside the full-screen Person profile view (`OutsideThread.profile`).
struct ProfilePresentation: Identifiable {
    let id = UUID()
    let ref: String
    let name: String?
    var origin: String? = nil
    var client: String? = nil
    /// The chat whose head opened it: its own settings are one tap from here.
    var chat: ChatPageTarget? = nil
}

/// Someone's profile: their face and what they are to him; how to reach them (an organization with no way in shows its
/// people there); pending requests about them; where things stand and the last days (`PersonNow.Top`), their portrait
/// (`PersonNow.Portrait`), then their open matters; their details. With no top yet, their matters and Life's reading of
/// them (their situation) as text, then the portrait. Opened from their chat, that
/// chat's settings last.
struct ProfileView: View {
    let ref: String
    var name: String? = nil
    var origin: String? = nil
    var client: String? = nil
    var chat: ChatPageTarget? = nil
    @Environment(LifeStore.self) private var life
    @Environment(HiddenContentController.self) private var hiddenContent
    @Environment(ReadStore<SettingsView>.self) private var settingsRead
    @Environment(OutsideThreadDoor.self) private var door
    @Environment(ThreadRequests.self) private var cards
    @Environment(PartyBook.self) private var parties
    @Environment(ReadStore<PersonNow>.self) private var person
    @Environment(ReadStore<ReachPage>.self) private var personReach

    /// Whether this opening showed the situation as text: it then stays text, so a top written meanwhile never moves what
    /// he reads. A top no longer valid goes at once.
    @State private var opensOnText = false
    @State private var portraits = PortraitOpening()
    /// Whether this opening waited for `/reach` or `<ref>/now`: late sections stagger in with `arrives(after:)`, while
    /// cached opens draw crisp on frame 0.
    @State private var didWaitForReach = false
    @State private var didWaitForLate = false

    private var read: PersonNow? { person[ref].value }
    private var hasNoTop: Bool { read.map { $0.top == nil } ?? false }

    /// The room above where things stand, and between sections.
    private static let leadRoom = Metrics.Spacing.xl + Metrics.Spacing.s
    private static let sectionRoom = Metrics.Spacing.xxl - Metrics.Spacing.xs

    /// Who it is, as far as the phone knows before the read.
    private var party: Party? { read?.row.party ?? parties.byRef[ref] }
    private var displayName: String { party?.name ?? name ?? "" }
    private var shownReach: [PersonNow.Reach] { read?.reach ?? personReach[ref].value?.reach ?? [] }
    private var hasReachRow: Bool { !shownReach.isEmpty || !(read?.members.isEmpty ?? true) }

    private var isLoadingLate: Bool { person[ref].isAwaitingFirstValue && !life.isOutOfReach }
    private var isHiddenInLife: Bool { settingsRead.value?.hiddenInLife?.personRefs.contains(ref) == true }
    private func lateOrder(_ step: Int) -> Int? { didWaitForLate ? step : nil }

    var body: some View {
        let top = opensOnText ? nil : read?.top
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if isLoadingLate || party != nil || name != nil { head }
            if let annotations = read?.annotations, !annotations.isEmpty {
                PluginAnnotationPills(annotations: annotations) { annotation in
                    door.open(.plugin(.annotation(annotation)), zoom: .system)
                }
            }
            VStack(alignment: .leading, spacing: top == nil ? Metrics.Spacing.l : Self.leadRoom) {
                if hasReachRow {
                    ReachRow(reach: shownReach, members: read?.members ?? [], name: displayName)
                        .arrives(after: didWaitForReach ? 1 : nil)
                }
                if let read {
                    if !read.asks.isEmpty {
                        CardList(rows: CardRow.rows(of: read.asks, ask: cards.ask))
                            .arrives(after: lateOrder(1))
                    }
                    if let top {
                        VStack(alignment: .leading, spacing: Self.sectionRoom) {
                            WhereThingsStand(top: top).arrives(after: lateOrder(1))
                            RecentDays(top: top).arrives(after: lateOrder(2))
                            portrait(read).arrives(after: lateOrder(3))
                            matters(read.openShown(isAll: false, all: nil)).arrives(after: lateOrder(4))
                        }
                    } else {
                        matters(read.openShown(isAll: false, all: nil)).arrives(after: lateOrder(1))
                        SituationView(parts: read.situation).arrives(after: lateOrder(2))
                        portrait(read)
                            .padding(.top, Self.sectionRoom - Metrics.Spacing.l)
                            .arrives(after: lateOrder(3))
                    }
                } else if case .failed(let message) = person[ref].phase {
                    PageLoadNotice.failed(message) { refreshProfile() }
                } else if isLoadingLate {
                    Spinner(size: .small)
                        .foregroundStyle(Palette.muted)
                        .fadesIn(after: PageLoading.wait)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, Metrics.Spacing.l)
                        .accessibilityLabel("Loading details")
                } else {
                    PageLoadNotice.unreachable { refreshProfile() }
                }
            }
            VStack(alignment: .leading, spacing: top == nil ? Metrics.Spacing.l : Self.sectionRoom) {
                if let read {
                    details([read.row.party.lineBelow].compactMap(\.self) + read.detailsBelow.map(\.text))
                        .arrives(after: lateOrder(top == nil ? 4 : 5))
                }
                if (read?.row.party.ref ?? ref) != "person:me" {
                    if let party, party.kind == .person { PersonLifeSection(party: party) }
                    HowLifeHandles(
                        title: "How Life handles this",
                        subject: read?.instructionSubject ?? .person(ref),
                        name: displayName)
                    SettingsRowButton(
                        title: isHiddenInLife ? "Show in Life" : PhoneCopy.hideInLife,
                        detail: isHiddenInLife
                            ? "Hidden from lists, search, widgets, and alerts"
                            : "Keep out of lists, search, widgets, and alerts"
                    ) {
                        toggleHiddenInLife(ref: read?.row.party.ref ?? ref, name: displayName)
                    }
                    .disabled(life.isOutOfReach)
                }
            }
            .padding(.top, top == nil ? Metrics.Spacing.zero : Self.sectionRoom - Metrics.Spacing.l)
            if let chat {
                SettingsRowButton(
                    title: "Chat settings", detail: "Notifications, mute, archive, hidden messages",
                    zooming: { door.open(.messaging(.chatInfo(chat)), zoom: .from($0)) }
                )
            }
        }
        .motion(Motion.follows, value: read != nil)
        .motion(Motion.follows, value: hasReachRow)
        .onAppear {
            life.seedCachedPersonIfNeeded(ref)
            if isLoadingLate {
                didWaitForLate = true
                if !hasReachRow { didWaitForReach = true }
            }
        }
        .onChange(of: isLoadingLate) { _, loading in
            if loading {
                didWaitForLate = true
                if !hasReachRow { didWaitForReach = true }
            }
        }
        .onChange(of: hasNoTop, initial: true) { if hasNoTop { opensOnText = true } }
        // Doubly optional: a page read with no portrait is an opening too, a page not read yet is not.
        .onChange(of: read.map(\.portrait), initial: true) { _, served in
            if let served { portraits.take(served) }
        }
        .task(id: ref) { await refresh() }
        .onChange(of: life.isOutOfReach) { _, isOutOfReach in
            if !isOutOfReach, read == nil { refreshProfile() }
        }
    }

    @ViewBuilder private func portrait(_ read: PersonNow) -> some View {
        if let shown = portraits.showing(read.portrait) {
            PersonPortrait(portrait: shown, person: read, sectionRoom: Self.sectionRoom)
        }
    }

    /// The face, the name and what they are to him: what is known stands from the first frame and never moves (a face
    /// not known yet has its room kept), the rest fades in with the read.
    private var head: some View {
        VStack(spacing: Metrics.Spacing.s) {
            ZStack {
                if let party { Face(party: party, size: Metrics.profileFace).transition(Motion.replaces) }
            }
            .frame(width: Metrics.profileFace, height: Metrics.profileFace)
            if let name = party?.name ?? name {
                Text(name).font(.profileName).multilineTextAlignment(.center).transition(Motion.replaces)
            }
            if let line = party?.shortLine {
                Text(line).foregroundStyle(Palette.muted).multilineTextAlignment(.center).transition(Motion.replaces)
            }
            if let facts = read?.facts() {
                Text(facts).font(.line).foregroundStyle(Palette.muted).multilineTextAlignment(.center)
                    .transition(Motion.replaces)
            }
            if isHiddenInLife {
                Text("Hidden in Life").font(.meta).foregroundStyle(Palette.muted)
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func refresh() async {
        life.seedCachedPersonIfNeeded(ref)
        let named = origin.flatMap(URL.init(string:)).map { PairingTarget(origin: $0, clientID: client) }
        guard let target = named ?? life.pairedTarget else { return }
        if person[ref].value == nil {
            async let reach: Void = life.refreshPersonReach(ref, for: target)
            async let now: Void = life.refreshPerson(ref, for: target)
            _ = await (reach, now)
        } else {
            await life.refreshPerson(ref, for: target)
        }
    }

    /// Their active matters, each opening its full-screen Matter view.
    @ViewBuilder private func matters(_ open: [MatterRow]) -> some View {
        if !open.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text("Active matters").font(.header).accessibilityAddTraits(.isHeader)
                Text("Quiet matters aren’t shown.").font(.line).foregroundStyle(Palette.muted)
                ForEach(open, id: \.id) { MatterLinkRow(matter: $0, origin: origin, client: client) }
            }
        }
    }

    /// Their work, family, handles and home's whole address (`detailsBelow`: the facts line has the rest), as his directory and
    /// Contacts give them.
    @ViewBuilder private func details(_ details: [String]) -> some View {
        if !details.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                ForEach(Array(details.enumerated()), id: \.offset) { _, detail in
                    Text(detail).font(.line).foregroundStyle(Palette.muted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func refreshProfile() { Task { await refresh() } }

    private func toggleHiddenInLife(ref: String, name: String) {
        let target = HiddenInLifeTarget.person(ref: ref, name: name)
        let hidden = isHiddenInLife
        Task { _ = hidden ? await hiddenContent.show(target) : await hiddenContent.hide(target) }
    }

}
