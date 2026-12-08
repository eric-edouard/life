import LifeConnector
import LifeUI
import SwiftUI

#if DEBUG
    #Preview("Rows: a server's value, five states") {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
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
