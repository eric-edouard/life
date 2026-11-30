#if DEBUG
    import SwiftUI

    struct CatalogGallery: View {
        var close: (() -> Void)?
        @State private var search = ""
        @State private var selected: String?

        static let modelKinds: [String: String] = [
            "DocumentBlock": "document",
            "ItemsBlock": "items",
            "PhraseBlock": "phrase",
            "PicturesBlock": "pictures",
            "PlaceBlock": "place",
            "QuestionBlock": "question",
            "LiveSettingsBlock": "settings",
            "TableBlock": "table",
            "WhichPersonBlock": "which_person",
        ]

        private var groups: [(name: String, components: [String])] {
            let query = search.filter { $0.isLetter || $0.isNumber }
            return CatalogView.groups.compactMap { group in
                let matches = group.components.filter { component in
                    query.isEmpty
                        || [group.name, component, Self.modelKinds[component] ?? ""]
                            .contains { value in
                                value.filter { $0.isLetter || $0.isNumber }.localizedCaseInsensitiveContains(query)
                            }
                }.sorted()
                return matches.isEmpty ? nil : (group.name, matches)
            }
        }

        var body: some View {
            NavigationStack {
                List {
                    ForEach(groups, id: \.name) { group in
                        Section(group.name) {
                            ForEach(group.components, id: \.self) { component in
                                Button {
                                    selected = component
                                } label: {
                                    HStack {
                                        VStack(alignment: .leading, spacing: Metrics.Spacing.xs) {
                                            Text(component).font(.body15)
                                            if let kind = Self.modelKinds[component] {
                                                Text(verbatim: kind).font(.meta).foregroundStyle(Palette.muted)
                                            }
                                        }
                                        Spacer()
                                        Image(systemName: "chevron.right").foregroundStyle(Palette.muted)
                                            .accessibilityHidden(true)
                                    }
                                    .contentShape(Rectangle())
                                }
                                .listRowBackground(Palette.card)
                            }
                        }
                    }
                }
                .scrollContentBackground(.hidden)
                .background(Palette.bg)
                .navigationTitle("Component gallery")
                .searchable(
                    text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Find a component"
                )
                .toolbar {
                    if let close {
                        CloseItem(close: close)
                    }
                }
                .navigationDestination(
                    isPresented: Binding(
                        get: { selected != nil }, set: { if !$0 { selected = nil } }
                    )
                ) {
                    if let selected { detail(selected).id(selected) }
                }
            }
            .preferredColorScheme(.dark)
            .tint(Palette.fg)
        }

        private func detail(_ component: String) -> some View {
            ScrollView {
                VStack(alignment: .leading, spacing: Metrics.Spacing.xl) {
                    CatalogView(component: component)
                    if let kind = Self.modelKinds[component], let metadata = CatalogMetadata.byKind[kind] {
                        field("Model code name", kind)
                        field("Description", metadata.guide)
                        field("Parameters", metadata.parameterList)
                        DisclosureGroup("Full parameter schema") {
                            Text(verbatim: metadata.parameters).font(.body15).textSelection(.enabled)
                        }
                        field("Example", metadata.example)
                        field("Available since catalog", String(metadata.since))
                        field("Raw model text", metadata.raw)
                    } else {
                        Text("The model cannot choose this component.").font(.line).foregroundStyle(Palette.muted)
                    }
                }
                .padding(Metrics.Spacing.l)
                .frame(maxWidth: Metrics.phoneWidth, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .background(Palette.bg)
            .navigationTitle(component)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                let pages = groups.flatMap(\.components)
                if let index = pages.firstIndex(of: component) {
                    ToolbarItemGroup(placement: .bottomBar) {
                        Button("Previous") { selected = pages[index - 1] }.disabled(index == pages.startIndex)
                        Spacer()
                        Button("Next") { selected = pages[index + 1] }.disabled(index + 1 == pages.endIndex)
                    }
                }
            }
        }

        private func field(_ label: String, _ value: String) -> some View {
            VStack(alignment: .leading, spacing: Metrics.Spacing.s) {
                Text(label).font(.heading).foregroundStyle(Palette.muted)
                Text(verbatim: value).font(.body15).textSelection(.enabled)
            }
        }
    }
#endif
