// Shared types and constants for public release orchestration.
import type {
  ReadPrTitles,
  ReleaseWorkflowRun,
  RemoteTagDetails,
  RemoteTagLookup,
} from "./release-notes";

export type {
  ReleaseWorkflowRun,
  RemoteTagDetails,
  RemoteTagLookup,
} from "./release-notes";

export const INLINE_CHANGES_LIMIT = 40_000;
export const RERUN_GRACE_MS = 1_800_000;

export interface ReleaseIo {
  common: string;
  createTag: (version: string, commit: string, messageFile: string) => void;
  cwd: string;
  deleteLocalTag: (version: string) => void;
  hasLauncher: () => boolean;
  launchAgent: (
    brief: string,
    title: string,
    role: "changelog" | "coordinate"
  ) => string;
  mail: (subject: string, text: string) => boolean;
  /** Enqueues internal Pilots delivery; "pending" keeps watching (not ready, or another delivery unsettled). */
  enqueuePilots?: (release: {
    commit: string;
    isPrepareSucceeded: boolean;
    previous: string | undefined;
    published: string[];
    version: string;
  }) => Promise<void | "pending">;
  now: () => string;
  pushTag: (version: string) => {
    code: number;
    stderr: string;
    stdout: string;
  };
  readPrTitles: ReadPrTitles;
  /** The tag's own release run has a successful prepare job (the owner approved it). Throws when unreadable. */
  readIsPrepareSucceeded: (tag: { commit: string; version: string }) => boolean;
  readPublished: () => string[];
  readReleaseRun: (version: string) => ReleaseWorkflowRun | undefined;
  readRemoteTag: (version: string) => RemoteTagLookup;
  readRemoteTagDetails: (version: string) => RemoteTagDetails | undefined;
  root: string;
  scrubNotes: (text: string) => Promise<void>;
  withProductionLock?: <T>(fn: () => Promise<T>) => Promise<T>;
}

export interface StartResult {
  changesFile: string;
  commit: string;
  previous: string | undefined;
  reusedSpeculative?: boolean;
  thread: string;
  version: string;
}

export interface SpeculativeStartResult {
  candidate: string;
  changesFile: string;
  intendedVersion: string;
  notesPath: string;
  previous: string | undefined;
  rcTag: string;
  reusedExisting: boolean;
  thread: string;
}

export interface CompleteInput {
  audit: string;
  notesFile: string;
  token: string;
  version: string;
}

export interface CompleteResult {
  commit: string;
  isPromotionPaused: boolean;
  message: string;
  version: string;
}

export interface ResumeResult {
  outcome: "published" | "unpublished";
  version: string;
}
