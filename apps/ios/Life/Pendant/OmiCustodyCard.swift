import LifeUI
import PendantProtocol
import SwiftUI

/// An Omi whose firmware frees audio from the pendant as soon as the phone receives it (`OmiFirmware`): the owner
/// accepted the risk on Oct 22 and the user is told it plainly, with the update that fixes it (`docs/pendant.md`).
struct OmiCustodyCard: View {
    let revision: String?

    var model: String? = nil

    var body: some View {
        DisclosureGroup {
            Text(detail).font(.line).foregroundStyle(Palette.muted)
            if let revision { Text("Omi firmware \(revision)").font(.line).foregroundStyle(Palette.faint) }
        } label: {
            Text("Keep Life open during sync to avoid losing audio.")
                .font(.line).foregroundStyle(Palette.muted)
        }
        .accessibilityIdentifier("pendant.card.omiCustody")
    }

    private var detail: String {
        guard let revision else { return "This Omi may erase audio before the phone finishes saving it." }
        let risk =
            "This Omi erases audio as soon as it sends it. Closing Life before it finishes saving can lose that audio."
        guard
            OmiFirmwareUpdate.isOffered(
                kind: .omi, model: model, revision: revision, imageVersion: OmiFirmware.custodyFixedIn)
        else { return risk + " Life can’t safely update this version." }
        return risk + " A firmware update can prevent this."
    }
}
