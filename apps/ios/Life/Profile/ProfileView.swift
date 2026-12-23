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
}

/// Full-screen Person profile wrapped in `PageShell`.

/// Someone's profile: their face and what they are to him; pending requests about them and their open matters;
/// Life's reading of them (their situation, as the night wrote it); their details and how to reach them.
struct ProfileView: View {
    let ref: String
    var name: String? = nil
    var origin: String? = nil
    var client: String? = nil
    @Environment(LifeStore.self) private var life
    @Environment(ThreadRequests.self) private var cards
    @Environment(PartyBook.self) private var parties
    @Environment(\.openURL) private var openURL

    private var read: PersonNow? { life.person[ref]?.value }

    /// Who it is, as far as the phone knows before the read.
    private var party: Party? { read?.row.party ?? parties.byRef[ref] }

    private var isLoading: Bool { (life.person[ref] ?? ReadState()).isAwaitingFirstValue && !life.isOutOfReach }

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
            if isLoading || party != nil || name != nil { head }
            if let read {
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    if !read.asks.isEmpty { CardList(rows: CardRow.rows(of: read.asks, ask: cards.ask)) }
                    matters(read.openShown(isAll: false, all: nil))
                    SituationView(parts: read.situation)
                }
                .arrivesAfterLoading(1)
                VStack(alignment: .leading, spacing: Metrics.Spacing.l) {
                    details(read.details)
                    reach(read.reach)
                    if read.row.party.ref != "person:me" {
                        HowLifeHandles(
                            title: "How Life handles this", subject: read.instructionSubject, name: read.row.party.name)
                    }
                }
                .arrivesAfterLoading(2)
            } else if case .failed(let message)? = life.person[ref]?.phase {
                PageLoadNotice.failed(message) { refreshProfile() }
            } else if !isLoading {
                PageLoadNotice.unreachable { refreshProfile() }
            }
        }
        .task { await refresh() }
        .onChange(of: life.isOutOfReach) { _, isOutOfReach in
            if !isOutOfReach, read == nil { refreshProfile() }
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
            if let line = party?.line {
                Text(line).foregroundStyle(Palette.muted).multilineTextAlignment(.center).transition(Motion.replaces)
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func refresh() async {
        let named = origin.flatMap(URL.init(string:)).map { PairingTarget(origin: $0, clientID: client) }
        guard let target = named ?? life.pairedTarget else { return }
        await life.refreshPerson(ref, for: target)
    }

    /// Their active matters, each opening its full-screen Matter view.
    @ViewBuilder private func matters(_ open: [MatterRow]) -> some View {
        if !open.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                Text("Active matters").font(.rowTitle)
                Text("Quiet matters aren’t shown.").font(.line).foregroundStyle(Palette.muted)
                ForEach(open, id: \.id) { MatterLinkRow(matter: $0, origin: origin, client: client) }
            }
        }
    }

    /// Their birthday, home, work, family and handles, as his directory and Contacts give them.
    @ViewBuilder private func details(_ details: [PersonNow.Detail]) -> some View {
        if !details.isEmpty {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                ForEach(Array(details.enumerated()), id: \.offset) { _, detail in
                    Text(detail.text).font(.line).foregroundStyle(Palette.muted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// How to reach them: a round button per account, its app's mark, no words (VoiceOver says which app and account).
    @ViewBuilder private func reach(_ reach: [PersonNow.Reach]) -> some View {
        let accounts = reach.flatMap { page in page.accounts.map { (page, $0) } }
        if !accounts.isEmpty {
            HStack(spacing: Metrics.Spacing.m) {
                ForEach(Array(accounts.enumerated()), id: \.offset) { _, entry in
                    if let url = URL(string: entry.1.open.url) {
                        Button {
                            openURL(url)
                        } label: {
                            NetworkMark(network: entry.0.network, size: Metrics.Spacing.xl)
                                .frame(width: Metrics.disc, height: Metrics.disc).background(Palette.tint, in: .circle)
                                .frame(minWidth: Metrics.tapTarget, minHeight: Metrics.tapTarget)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(entry.0.label), \(entry.1.title ?? entry.1.handle)")
                    }
                }
            }
            .frame(maxWidth: .infinity)
        }
    }
    private func refreshProfile() { Task { await refresh() } }

}
