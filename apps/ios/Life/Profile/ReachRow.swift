import LifeNavigation
import LifeWire
import LifeUI
import SwiftUI

/// The ways to reach someone, right under who they are: a round button per app in Life's order (`Reach`), its mark, its
/// name and when it was last used. An app with several accounts offers them in its menu. An organization with no way in
/// shows its people there instead, each opening their page.
struct ReachRow: View {
    let reach: [PersonNow.Reach]
    let members: [PersonNow.Member]
    /// Whose page it is: the name their chat opens under.
    let name: String
    @Environment(LifeReachability.self) private var reachability
    @Environment(\.openURL) private var openURL

    var body: some View {
        if !reach.isEmpty {
            RoundButtonRow { ForEach(reach) { app in if let newest = app.accounts.first { button(app, newest) } } }
        } else if !members.isEmpty {
            RoundButtonRow { ForEach(members) { button($0) } }
        }
    }

    private func button(_ app: PersonNow.Reach, _ newest: PersonNow.Reach.Account) -> some View {
        Group {
            if app.accounts.count == 1 {
                Button {
                    open(newest)
                } label: {
                    label(app, newest)
                }
            } else {
                Menu {
                    ForEach(app.accounts) { account in
                        Button {
                            open(account)
                        } label: {
                            Text(account.title ?? account.handle)
                            Text(
                                [account.title == nil ? nil : account.handle, lastUsed(account)]
                                    .compactMap(\.self).joined(separator: " · "))
                        }
                    }
                } label: {
                    label(app, newest)
                }
            }
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(app.label), \(newest.title ?? newest.handle)")
        .accessibilityValue(lastUsed(newest).map { "Last used \($0)" } ?? "")
    }

    private func button(_ member: PersonNow.Member) -> some View {
        Button {
            if let url = URL.lifeOpen(member.party.ref, name: member.party.name) { openURL(url) }
        } label: {
            RoundButtonLabel(name: member.party.name, note: member.line) {
                Face(party: member.party, size: Metrics.tapTarget)
            }
        }
        .buttonStyle(.plain)
    }

    private func label(_ app: PersonNow.Reach, _ newest: PersonNow.Reach.Account) -> some View {
        RoundButtonLabel(name: app.label, note: lastUsed(newest)) {
            NetworkMark(network: app.network == "call" ? "phone" : app.network, size: Metrics.Spacing.xl)
                .frame(width: Metrics.tapTarget, height: Metrics.tapTarget).background(Palette.tint, in: .circle)
        }
    }

    private func lastUsed(_ account: PersonNow.Reach.Account) -> String? {
        account.lastAt.map { chatRowTimeOf($0, now: reachability.now(), calendar: .autoupdatingCurrent) }
    }

    /// Its app, or its chat in Life's Messaging, pushed under their name like any chat opened from a page.
    private func open(_ account: PersonNow.Reach.Account) {
        guard let url = URL(string: account.open.url) else { return }
        if case .open(let ref, _, _, _) = LinkAction(url: url, isPairLink: false, isPairing: false),
            let chat = URL.lifeOpen(ref, name: name)
        {
            openURL(chat)
        } else {
            openURL(url)
        }
    }
}

/// Centred while they all fit, else scrolled sideways.
private struct RoundButtonRow<Buttons: View>: View {
    @ViewBuilder let buttons: Buttons

    var body: some View {
        ViewThatFits(in: .horizontal) {
            row
            // Room after the last button, so it never ends hard against the edge.
            ScrollView(.horizontal) { row }.scrollIndicators(.hidden)
                .contentMargins(.trailing, Metrics.Spacing.l, for: .scrollContent)
        }
        .frame(maxWidth: .infinity)
    }

    private var row: some View { HStack(alignment: .top, spacing: Metrics.Spacing.s) { buttons } }
}

/// A round button's circle, its name under it and a small muted note; the whole column takes the tap.
private struct RoundButtonLabel<Circle: View>: View {
    let name: String
    let note: String?
    @ViewBuilder let circle: Circle
    @ScaledMetric private var width = Metrics.reachButton

    var body: some View {
        VStack(spacing: Metrics.Spacing.xs) {
            circle
            Text(name).font(.line).foregroundStyle(Palette.fg)
            if let note { Text(note).font(.meta).foregroundStyle(Palette.muted) }
        }
        .multilineTextAlignment(.center)
        .frame(width: width).contentShape(.rect)
    }
}
