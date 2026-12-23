// Only incomplete labeling lives here; accepted pages/pieces belong to SQLite. A worker restart
// discards its open streams, while completed late pieces remain reusable until their batch commits.
import type { pagePieces } from "@voice/db/schema";

import type { Piece } from "./page-rules";

interface OpenPiece {
  life: number;
  piece: Piece;
}
type LateRows = Map<string, typeof pagePieces.$inferInsert>;
// Where the labeled pages end when no piece is open, and why the audio after them can't follow the last piece: a page
// without audio is in no piece, and only its reading told a quiet one from one that couldn't be read or placed.
export interface PageTrail {
  breaks: string[];
  page: number;
}
interface PendingLabels {
  late?: LateRows;
  open?: OpenPiece;
  trail?: PageTrail;
}

export class PageLabelState {
  private readonly pending = new Map<string, PendingLabels>();
  private life: number | undefined;

  private prune(sourceId: string) {
    const state = this.pending.get(sourceId);
    if (state && !(state.open || state.late || state.trail)) {
      this.pending.delete(sourceId);
    }
  }
  private source(sourceId: string) {
    const state = this.pending.get(sourceId) ?? {};
    this.pending.set(sourceId, state);
    return state;
  }
  private workerChanged(life: number) {
    if (this.life !== life) {
      this.life = life;
      for (const [id, state] of this.pending) {
        state.open = undefined;
        this.prune(id);
      }
    }
  }
  openPiece(sourceId: string, life: number) {
    this.workerChanged(life);
    return this.pending.get(sourceId)?.open?.piece;
  }
  holdOpen(sourceId: string, open: OpenPiece) {
    this.workerChanged(open.life);
    this.source(sourceId).open = open;
  }
  releaseOpen(sourceId: string) {
    const state = this.pending.get(sourceId);
    if (state) {
      state.open = undefined;
      this.prune(sourceId);
    }
  }
  trail(sourceId: string) {
    return this.pending.get(sourceId)?.trail;
  }
  setTrail(sourceId: string, trail: PageTrail | undefined) {
    this.source(sourceId).trail = trail;
    this.prune(sourceId);
  }
  completedLate(sourceId: string) {
    return this.pending.get(sourceId)?.late;
  }
  retryLate(sourceId: string, rows: LateRows) {
    this.source(sourceId).late = rows;
  }
  commitLate(sourceId: string) {
    const state = this.pending.get(sourceId);
    if (state) {
      state.late = undefined;
      this.prune(sourceId);
    }
  }
}
