// Components (`#/components`): Life's HTML design system (docs/design/system/), each component by its Swift name with
// what it takes (its module's own words), drawn by the library from the first shown kind it draws, and the kinds it
// draws.
import overview from "virtual:component-overview";
import pages from "virtual:shown-kinds";

import { ComponentOverview } from "./component-overview";
import { propsOf } from "./in-code";
import { Drawing, Header, kindHrefOf } from "./parts";

function exampleOf(name: string, sample: unknown) {
  const drawn = pages.filter((p) => p.entry.component === name);
  const example = drawn.find((p) => p.example !== undefined);
  const props = example ? propsOf(example, example.example) : sample;
  return (
    <>
      {props === undefined ? (
        <p className="text-faint text-meta m-0">
          No shown kind gives it an example yet.
        </p>
      ) : (
        <Drawing component={name} props={props} />
      )}
      {drawn.length ? (
        <p className="text-meta m-0 flex flex-wrap gap-x-3">
          {drawn.map((p) => (
            <a className="text-fg" href={kindHrefOf(p)} key={p.kind}>
              {p.kind}
            </a>
          ))}
        </p>
      ) : null}
    </>
  );
}

export function Library() {
  return (
    <div className="flex max-w-4xl flex-col gap-12">
      <Header
        about="Life's HTML design system: one module per component, named as its Swift type, drawing its markup from the shown kind's JSON. Pages compose them and never restyle."
        title="Components"
      />
      <ComponentOverview example={exampleOf} overview={overview} />
    </div>
  );
}
