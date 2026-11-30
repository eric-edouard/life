// Components (`#/components`): Life's HTML design system (docs/design/system/), each component by its Swift name with
// what it takes (its module's own words), drawn by the library from the first shown kind it draws, and the kinds it
// draws.
import pages from "virtual:shown-kinds";
import { useEffect, useState } from "react";
import { urlOf } from "../catalog";
import { previewPropsOf } from "../shown-kind";
import { servedFilesIn } from "../site";
import { Drawing, Header, kindHrefOf, useLibrary } from "./parts";

const LEADING_COMMENT = /^(?:\/\/.*\n)+/;
const COMMENT_MARK = /^\/\/ ?/gm;

/** A component's module: its folder mirrors its Swift view's. */
const moduleOf = (name: string) =>
  servedFilesIn("system").find((path) => path.endsWith(`/${name}.js`)) ?? "";

/** A module's leading comment: what it draws and the props it takes. */
function useAbout(name: string) {
  const [about, setAbout] = useState("");
  useEffect(() => {
    let current = true;
    fetch(urlOf(moduleOf(name)))
      .then((r) => r.text())
      .then((text) => {
        if (current) {
          setAbout(
            (LEADING_COMMENT.exec(text)?.[0] ?? "").replace(COMMENT_MARK, "")
          );
        }
      });
    return () => {
      current = false;
    };
  }, [name]);
  return about;
}

function Component({ name }: { name: string }) {
  const about = useAbout(name);
  const drawn = pages.filter((p) => p.entry.component === name);
  const example = drawn.find((p) => p.example !== undefined);
  return (
    <section className="flex flex-col gap-3">
      <h2 className="m-0 font-semibold text-title">{name}</h2>
      <p className="m-0 max-w-[70ch] text-muted text-row-line">{about}</p>
      {example ? (
        <Drawing
          component={name}
          props={previewPropsOf(
            example.kind,
            example.wireExample ?? example.example
          )}
        />
      ) : (
        <p className="m-0 text-faint text-meta">
          No shown kind gives it an example yet.
        </p>
      )}
      {drawn.length ? (
        <p className="m-0 flex flex-wrap gap-x-3 text-meta">
          {drawn.map((p) => (
            <a className="text-fg" href={kindHrefOf(p)} key={p.kind}>
              {p.kind}
            </a>
          ))}
        </p>
      ) : null}
    </section>
  );
}

export function Library() {
  const components = useLibrary();
  return (
    <div className="flex max-w-4xl flex-col gap-12">
      <Header
        about="Life's HTML design system: one module per component, named as its Swift type, drawing its markup from the shown kind's JSON. Pages compose them and never restyle."
        title="Components"
      />
      {Object.keys(components).map((name) => (
        <Component key={name} name={name} />
      ))}
    </div>
  );
}
