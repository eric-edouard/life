import LifeNavigation
import LifeSettingsMeta
import LifeReadState
import LifeThreadState
import LifeUI
import LifeWire
import SwiftUI

/// Quiet on-device diagnosis card shown when an AI provider fails, with a one-tap deep link into the matching
/// Settings page (`life://open?screen=settings/<slug>`).
struct ProviderFailureDiagnosisCard: View {
    let diagnosis: ProviderDiagnosis
    /// Set to false when already viewing the recommended Settings destination (e.g. `diagnostics` on DiagnosticsPage).
    var showsAction = true
    let open: (ProviderDiagnosis) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Metrics.Spacing.m) {
            HStack(spacing: Metrics.Spacing.xs) {
                Glyph(.sparkle, size: 14)
                    .foregroundStyle(Palette.ai)
                    .accessibilityHidden(true)
                Text(diagnosis.source == .appleFoundationModel ? "On-device diagnostics" : "Suggested next step")
                    .font(.lineStrong)
                    .foregroundStyle(Palette.muted)
            }
            Text(diagnosis.summary)
                .font(.body15)
                .foregroundStyle(Palette.fg)
                .fixedSize(horizontal: false, vertical: true)
            if showsAction {
                Button(diagnosis.actionLabel) { open(diagnosis) }
                    .buttonStyle(.pill(.filled, size: .row))
            }
        }
        .padding(Metrics.Spacing.l)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.tile, in: .rect(cornerRadius: Metrics.Settings.tileRadius))
        .accessibilityElement(children: .contain)
        .appears()
    }
}

/// Runs Apple Foundation Models diagnostics on-device when the latest Ask Life turn fails due to a provider error,
/// offering a plain-English diagnosis and direct Settings deep link.
struct ThreadProviderDiagnosisRow: View {
    let entry: ThreadEntry
    let settings: SettingsView?
    let integrations: IntegrationList?
    let isOutOfReach: Bool
    @Environment(OutsideThreadDoor.self) private var door: OutsideThreadDoor?
    @Environment(\.openURL) private var openURL
    @State private var diagnosis: ProviderDiagnosis?

    private var context: ProviderFailureContext {
        ProviderFailureContext.from(
            errorMessage: entry.failure,
            errorCode: entry.code,
            failureAction: entry.failureAction,
            settings: settings,
            integrations: integrations,
            isOutOfReach: isOutOfReach
        )
    }

    var body: some View {
        Group {
            if let diagnosis, diagnosis.source == .appleFoundationModel || entry.failureAction == nil {
                ProviderFailureDiagnosisCard(diagnosis: diagnosis) { result in
                    if let door {
                        door.openPage(SettingsPlace(result.settingsSlug), in: settings, zoom: .system)
                    } else if let url = result.deepLink {
                        openURL(url)
                    }
                }
                .padding(.top, Metrics.Spacing.s)
            }
        }
        .task(id: context) {
            diagnosis = await ProviderFailureDiagnostics.diagnose(context)
        }
    }
}
