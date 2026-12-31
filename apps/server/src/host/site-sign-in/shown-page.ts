/** One visible interactive control stamped with `data-life-ref` on an interactive sign-in card (never a password or value). */
export interface ShownElement {
  checked?: boolean | undefined;
  disabled?: boolean | undefined;
  label: string;
  ref: string;
  role?: string | undefined;
  tag: string;
  type?: string | undefined;
}

/** What the page shows: never a field's value, a script or a style. */
export interface ShownPage {
  /** Links he could see to other https addresses, for `nameElsewhere`: a worker gets names, never these addresses. */
  elsewhere?: { href: string; text: string }[] | undefined;
  elements?: ShownElement[] | undefined;
  links: { href: string; text: string }[];
  text: string;
  title: string;
  truncated: boolean;
  url: string;
}

/** A file the page links to, as it was fetched. */
export interface FetchedFile {
  bytes: Uint8Array;
  type: string;
}
