#if DEBUG
    import LifeUI
    import SwiftUI

    /// One named sample in the catalog (`CatalogView.Sample`).
    struct CatalogSample: Identifiable {
        let id: String
        let route: (name: String, order: Int)?
        let model: CatalogMetadata?
        let render: () -> AnyView

        init<V: View>(
            _ name: String, route: (String, Int)? = nil, model: CatalogMetadata? = nil,
            @ViewBuilder _ build: @escaping () -> V
        ) {
            id = name
            self.route = route
            self.model = model
            render = { AnyView(VStack(alignment: .leading, spacing: Metrics.Spacing.m) { build() }) }
        }
    }
#endif
