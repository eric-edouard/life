// VACUUM INTO reads committed WAL data without holding the server's event loop. Only this
// disposable copy is edited: search is rebuilt by the normal index sweep after restore.
import { Database } from "bun:sqlite";
import { openReadOnly } from "@life/server/src/core/sqlite";

declare const self: Worker;
self.onmessage = ({ data }: MessageEvent<{ file: string; to: string }>) => {
  const source = openReadOnly(data.file);
  try {
    source.run("vacuum into ?", [data.to]);
  } finally {
    source.close(true);
  }
  const copy = new Database(data.to);
  try {
    // Voice samples/profiles are identity evidence, not rebuildable search data.
    copy.run("delete from search_passage_people");
    copy.run("delete from search_passages");
    copy.run("delete from search_index");
    copy.run("vacuum");
    copy.run("insert into search_text(search_text) values ('rebuild')");
  } finally {
    copy.close(true);
  }
  self.postMessage(null);
};
