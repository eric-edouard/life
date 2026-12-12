import { openWritable } from "../../core/sqlite";

export interface ExportStage {
  clone: (path: string) => number;
  insert: (chat: string, ms: number, message: string) => void;
  match: (ms: number, chat: string) => void;
  matchingChats: (chat: string, minimum: number) => string[];
  messages: (chat: string) => Iterable<{ message: string }>;
  span: () => { first: number | null; last: number | null } | null;
}

/** The import's private temporary tables spill to disk and disappear on close. No archive is opened here. */
export const withExportStage = <T>(use: (stage: ExportStage) => T): T => {
  const db = openWritable(":memory:");
  try {
    db.exec(`pragma temp_store=file;
    create temp table staged(chat text, ms integer, message text);
    create index temp.by_time on staged(ms);
    create index temp.by_chat on staged(chat,ms);
    create temp table matches(ms integer, chat text, unique(ms,chat));
    create temp table clones(path text primary key);`);
    const insert = db.prepare("insert into temp.staged values (?,?,?)");
    const match = db.prepare(
      "insert or ignore into temp.matches select ?1,?2 where exists(select 1 from staged where ms=?1)"
    );
    const clone = db.prepare("insert or ignore into temp.clones values (?)");
    return db.transaction(() =>
      use({
        insert: (chat, ms, message): void => {
          insert.run(chat, ms, message);
        },
        match: (ms, chat): void => {
          match.run(ms, chat);
        },
        clone: (path): number => clone.run(path).changes,
        matchingChats: (chat, minimum): string[] =>
          db
            .query<{ chat: string }, [string, number]>(`
        select h.chat from staged s join matches h on s.ms=h.ms where s.chat=?
        group by h.chat having count(*)>=?
        order by count(*) desc,min(printf('%020d:%020d',s.ms,h.rowid))
      `)
            .all(chat, minimum)
            .map((r) => r.chat),
        messages: (chat): Iterable<{ message: string }> =>
          db
            .query<{ message: string }, [string]>(
              "select message from staged where chat=? order by ms,rowid"
            )
            .iterate(chat),
        span: (): ReturnType<ExportStage["span"]> =>
          db
            .query<{ first: number | null; last: number | null }, []>(
              "select min(ms) as first,max(ms) as last from staged"
            )
            .get(),
      })
    )();
  } finally {
    db.close();
  }
};
