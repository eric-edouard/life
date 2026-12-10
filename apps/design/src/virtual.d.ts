declare module "virtual:design-files" {
  const files: string[];
  export default files;
}

declare module "virtual:shown-kinds" {
  const pages: import("../../../scripts/gen/shown-kinds").ShownKindPage[];
  export default pages;
}

declare module "virtual:component-overview" {
  const overview: ReturnType<
    typeof import("../../../scripts/gen/component-overview").readComponentOverview
  >;
  export default overview;
}
