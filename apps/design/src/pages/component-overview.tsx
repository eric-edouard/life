import type { ReactNode } from "react";

import type { readComponentOverview } from "../../../../scripts/gen/component-overview";

type Overview = ReturnType<typeof readComponentOverview>;

export function ComponentOverview({
  overview,
  example,
}: {
  overview: Overview;
  example: (name: string, sample: unknown) => ReactNode;
}) {
  return (
    <>
      {overview.components.map(
        ({
          name,
          about,
          design,
          swift,
          designInputs,
          swiftInputs,
          exceptions,
          example: sample,
        }) => (
          <section className="flex flex-col gap-3" key={name}>
            <h2 className="text-title m-0 font-semibold">{name}</h2>
            <p className="text-muted text-row-line m-0 max-w-[70ch]">{about}</p>
            <dl className="text-meta grid gap-2">
              <dt>Design file and inputs</dt>
              <dd className="m-0 break-words">
                <a href={`/${design}`}>{design}</a>
                <pre className="whitespace-pre-wrap">{designInputs}</pre>
              </dd>
              <dt>Swift view and inputs</dt>
              <dd className="m-0 break-words">
                {swift ?? "Drawn by the system"}
                <pre className="whitespace-pre-wrap">{swiftInputs}</pre>
              </dd>
              <dt>Open exceptions</dt>
              <dd className="m-0">
                {exceptions.length ? (
                  <ul>
                    {exceptions.map((e) => (
                      <li key={e}>{e}</li>
                    ))}
                  </ul>
                ) : (
                  "None recorded"
                )}
              </dd>
            </dl>
            {example(name, sample)}
          </section>
        )
      )}
      <section>
        <h2>Views awaiting a design ({overview.undesigned.length})</h2>
        <dl className="text-meta grid gap-2">
          {overview.undesigned.map((v) => (
            <div key={v.name}>
              <dt>{v.name}</dt>
              <dd className="text-muted m-0 break-words">{v.file}</dd>
              {v.exceptions.map((e) => (
                <dd className="text-meta m-0" key={e}>
                  {e}
                </dd>
              ))}
            </div>
          ))}
        </dl>
      </section>
      {overview.helpers.length > 0 && (
        <section>
          <h2>Other Swift control exceptions</h2>
          <ul>
            {overview.helpers.map((e) => (
              <li key={`${e.file}/${e.view}/${e.detail}`}>
                {e.view} · {e.rule} · {e.detail}{" "}
                <span className="text-muted break-words">{e.file}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
