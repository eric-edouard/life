import LifeWire
import LifeUI
import SwiftUI

#if DEBUG
    #Preview("Draft-ready landing: out of reach, then where it ends") {
        // The tap's skeleton with the out-of-reach notice; the lines a gone or failed landing leaves atop Messaging.
        VStack(alignment: .leading, spacing: 0) {
            let notice = OutOfReachNotice.of(isOffline: false)
            NoticeBlock(title: notice.title, message: notice.messagingLine(since: .now), mark: notice.mark)
            NoticeBlock(title: DraftReadyNotification.handled, mark: .alert)
            NoticeBlock(title: "Couldn’t open that draft: Life did not answer in time.", mark: .alert)
            PageLoadingSkeleton(kind: .chatList)
        }
        .padding(.horizontal, Metrics.Spacing.l)
        .background(Palette.bg)
    }

    #Preview("Rows: a server’s value, five states") {
        ScrollView {
            VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                RowGroup(label: "Asking, known, saving, saved, not changed", surface: .sheet) {
                    CatalogView.rowSamples
                }
                RowGroup(label: "A value and a menu", surface: .sheet) {
                    Row(title: "Low battery") {
                        RowMenu(title: "Low battery", choices: [(0, "Off"), (20, "Below 20%")], selection: 20) { _ in }
                    }
                }
            }
            .padding(Metrics.gutter)
        }
        .background(Palette.sheet)
        .preferredColorScheme(.dark)
    }

    #Preview("Rows: a permission, three states") {
        ScrollView {
            RowGroup(label: "Allowed, not asked, refused", surface: .sheet) {
                CatalogView.permissionSamples
            }
            .padding(Metrics.gutter)
        }
        .background(Palette.sheet)
        .preferredColorScheme(.dark)
    }
#endif
