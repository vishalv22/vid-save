export type AppPage = "home" | "downloads" | "settings" | "about";

export interface VideoOption {
  format_id: string;
  label: string;
  height: number;
  fps: number | null;
  container: string;
  has_audio: boolean;
  audio_format_id: string | null;
  size_bytes: number | null;
  size_is_estimate: boolean;
  is_default: boolean;
}

export interface AudioOption {
  format_id: string;
  label: string;
  bitrate_kbps: number;
  container: string;
  size_bytes: number | null;
  size_is_estimate: boolean;
  is_default: boolean;
}

export interface VideoInfo {
  id: string;
  title: string;
  uploader: string | null;
  duration_seconds: number | null;
  thumbnail_url: string | null;
  webpage_url: string;
  extractor: string | null;
  video_options: VideoOption[];
  audio_options: AudioOption[];
}

export type FetchStatus = "idle" | "fetching" | "ready" | "error";

export interface FetchState {
  status: FetchStatus;
  url: string;
  info: VideoInfo | null;
  error: string | null;
}

export type FetchEvent =
  | { type: "FETCH_START"; url: string }
  | { type: "FETCH_SUCCESS"; info: VideoInfo }
  | { type: "FETCH_ERROR"; error: unknown }
  | { type: "CLEAR" };

export interface OptionChip {
  text: string;
  kind: "res" | "fps" | "ext";
}

export interface OptionDisplayParts {
  label: string;
  chips: OptionChip[];
  sizeText: string;
}

export interface DownloadRequestPayload {
  url: string;
  mode: "video" | "audio";
  format_id: string;
  audio_format_id: string | null;
  label: string;
  size_bytes: number | null;
  title: string | null;
  thumbnail_url: string | null;
}

export const PAGES: AppPage[];
export const DEFAULT_PAGE: AppPage;

export function normalizePage(page: string): AppPage;
export function transitionRoute(currentPage: AppPage, target: string): AppPage;
export function pageTitle(page: AppPage): string;
export function initialFetchState(): FetchState;
export function validateHomeUrl(
  rawUrl: unknown
): { ok: true; url: string; error: null } | { ok: false; url: null; error: string };
export function processClipboardPaste(
  rawText: unknown
): { ok: true; value: string; error: null } | { ok: false; value: null; error: string };
export function mapHomeFetchError(rawError: unknown): string;
export function transitionFetchState(current: FetchState, event: FetchEvent): FetchState;
export function isValidFormatId(value: unknown): boolean;
export function buildHomeDownloadPayload(
  rawUrl: string,
  mode: "video" | "audio",
  option: VideoOption | AudioOption | null,
  meta?: { title?: string | null; thumbnail_url?: string | null }
):
  | { ok: true; payload: DownloadRequestPayload; error: null }
  | { ok: false; payload: null; error: string };
export function formatBytesBinary(bytes: number): string;
export function formatSizeBinary(
  sizeBytes: number | null | undefined,
  sizeIsEstimate: boolean
): string;
export function formatDuration(seconds: number | null | undefined): string;
export function getOptionsForMode(
  videoInfo: VideoInfo | null,
  mode: "video" | "audio"
): Array<VideoOption | AudioOption>;
export function getDefaultOptionIndex(
  options: Array<VideoOption | AudioOption>
): number;
export function getOptionDisplayParts(
  option: VideoOption | AudioOption | null,
  mode: "video" | "audio"
): OptionDisplayParts;
export function getNextModeForKey(
  currentMode: "video" | "audio",
  key: string
): "video" | "audio" | null;
export function getOptionIndexForKey(
  currentIndex: number,
  count: number,
  key: string
): number | null;
export function buildDownloadButtonLabel(
  option: VideoOption | AudioOption | null
): string;
