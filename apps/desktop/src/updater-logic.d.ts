export type UpdateStatus =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "ready"
  | "error";

export interface UpdateState {
  status: UpdateStatus;
  version: string | null;
  notes: string | null;
  progressPercent: number;
  error: string | null;
}

export type UpdateEvent =
  | { type: "CHECK_START" }
  | { type: "CHECK_NONE" }
  | { type: "CHECK_AVAILABLE"; version?: string | null; notes?: string | null }
  | { type: "CHECK_ERROR"; error: unknown }
  | { type: "DOWNLOAD_START" }
  | { type: "DOWNLOAD_PROGRESS"; percent: number }
  | { type: "DOWNLOAD_DONE" }
  | { type: "DOWNLOAD_ERROR"; error: unknown };

export function initialUpdateState(): UpdateState;
export function formatUpdaterError(rawError: unknown): string;
export function transitionUpdateState(
  current: UpdateState,
  event: UpdateEvent
): UpdateState;
export function hasActiveDownloadJobs(
  jobs: ReadonlyArray<{ status: string }>
): boolean;
