import sidebar from "./sidebar.json";

type Item =
  | string
  | {
      label: string;
      link?: string;
      items?: Item[];
      collapsed?: boolean;
      display?: "flat" | "group";
    };

function route(item: Item): Item {
  if (typeof item === "string") return `/${item}`;
  if (item.link !== undefined && item.link.length > 0) return item.link;
  return {
    label: item.label,
    display: item.collapsed === true ? "group" : "flat",
    collapsed: item.collapsed,
    items: item.items?.map(route),
  };
}

// A plain object: the repository's checks run without this folder's own packages.
export default {
  title: "Life docs",
  logo: { image: "/life.svg", text: "Docs" },
  theme: { mode: "system", toggle: false },
  content: { root: "./src/content/docs" },
  navigation: { sidebar: sidebar.map(route), repo: false },
  ai: { openInChat: false },
  agents: {
    api: false,
    catalog: false,
    skillMd: false,
    webmcp: false,
    agentReadability: false,
  },
  feedback: false,
  seo: { robots: false, og: { enabled: false }, rss: { enabled: false } },
  deployment: {
    site: "https://hostedbyme.app",
    base: process.env.DOCS_BASE ?? "/docs",
  },
};
