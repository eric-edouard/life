import Capture
import Incidents
import LifeNavigation
import LifeUI
import ServerAPI
import SwiftUI

/// "Change phone or pendant": a new phone beside this one, another pendant for it, or this pendant from another phone.
struct PendantChangePage: View {
    static let title = "Change phone or pendant"

    @Environment(CaptureStore.self) private var capture
    @Environment(ReportedPendantStore.self) private var reported
    @Environment(OutsideThreadDoor.self) private var door

    var body: some View {
        let place = reported.place(isConnectedHere: capture.isConnectedHere, hasKnownPendant: capture.hasKnownPendant)
        PicturePage(title: Self.title, subtitle: "What is changing?") {
            HStack(spacing: Metrics.Spacing.l) {
                HandsetPicture()
                ConnectLine(link: .apart).frame(width: Metrics.Settings.connectLine)
                HandsetPicture()
            }
        } choices: {
            SettingsRowButton(
                title: "My phone", detail: "Pair the new one with Life, then open Pendant there",
                id: "pendant.change.phone",
                zooming: { door.open(.settings(.phoneSheet(.newPhone)), zoom: .from($0)) })
            if place == .here {
                SettingsRowButton(
                    title: "My pendant", detail: "Use another one with this phone", id: "pendant.replace",
                    zooming: { door.open(.pendant(.replace), zoom: .from($0)) })
            } else if let title = ReportedPendant.pairHereTitle(for: reported.viewer) {
                SettingsRowButton(
                    title: title, detail: "From the phone that holds it", id: "pendant.change.here",
                    zooming: { door.open(.pendant(.pair), zoom: .from($0)) })
            }
        }
        .accessibilityIdentifier("pendant.changePage")
    }
}
