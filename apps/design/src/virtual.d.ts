declare module "virtual:design-files" {
  const files: string[];
  export default files;
}

declare module "virtual:shown-kinds" {
  const pages: import("./shown-kind").ShownKindPage[];
  export default pages;
}

declare module "virtual:component-overview" {
  const overview: import("./component-overview-data").ComponentOverviewData;
  export default overview;
}
