import LifeUI
import PendantProtocol
import SwiftUI

/// An Omi whose firmware frees audio from the pendant as soon as the phone receives it (`OmiFirmware`): the owner
/// accepted the risk on Oct 22 and the user is told it plainly, with the update that fixes it (`docs/pendant.md`).
struct OmiCustodyCard: View {
    let revision: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
            Text("This Omi deletes audio once it’s sent").font(.bodyStrong).foregroundStyle(Palette.fg)
                .accessibilityIdentifier("pendant.card.omiCustody")
            Text(detail).font(.line).foregroundStyle(Palette.muted)
            if let revision { Text("Omi firmware \(revision)").font(.line).foregroundStyle(Palette.faint) }
        }
        .box()
    }

    private var detail: String {
        let risk =
            "Its firmware deletes audio from the Omi as soon as the phone receives it, before Life has saved it. If the phone dies or quits mid-transfer, that audio is lost."
        guard
            OmiFirmwareUpdate.isOffered(
                kind: .omi, model: nil, revision: revision, imageVersion: OmiFirmware.custodyFixedIn)
        else { return risk + " Life can’t safely update this version. Keep Life open during sync." }
        let version = OmiFirmware.custodyFixedIn.map(String.init).joined(separator: ".")
        return risk + " Firmware \(version) fixes it."
    }
}
