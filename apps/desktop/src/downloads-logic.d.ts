export type DownloadTab = "downloading" | "finished" | "failed";

export interface TabCounts {
  downloading: number;
  finished: number;
  failed: number;
}

export const DOWNLOAD_TABS: DownloadTab[];

export function getTabForJobStatus(status: string): DownloadTab;
export function getTabCounts<T extends { status: string }>(jobs: T[]): TabCounts;
export function chooseDefaultDownloadsTab<T extends { status: string }>(jobs: T[]): DownloadTab;
export function filterJobsForTab<T extends { status: string; created_at: number }>(
  jobs: T[],
  tab: DownloadTab
): T[];
export function getEmptyStateForTab(tab: DownloadTab): string;
export function getNextTabForKey(currentTab: DownloadTab, key: string): DownloadTab | null;
export function formatDateAdded(timestampMs: number | null | undefined): string;
