import { invoke } from "@tauri-apps/api/core";

interface VideoOption {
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

interface AudioOption {
  format_id: string;
  label: string;
  bitrate_kbps: number;
  container: string;
  size_bytes: number | null;
  size_is_estimate: boolean;
  is_default: boolean;
}

interface VideoInfo {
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

type MediaMode = "video" | "audio";

let currentInfo: VideoInfo | null = null;

function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return "Duration unknown";
  }
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  const formatted = value >= 100 ? value.toFixed(0) : value.toFixed(1);
  return `${formatted} ${units[unitIdx]}`;
}

function formatOptionSize(sizeBytes: number | null, isEstimate: boolean): string {
  if (sizeBytes === null) {
    return "size unknown";
  }
  const prefix = isEstimate ? "~" : "";
  return `${prefix}${formatBytes(sizeBytes)}`;
}

window.addEventListener("DOMContentLoaded", () => {
  const form = document.querySelector<HTMLFormElement>("#fetch-form")!;
  const urlInput = document.querySelector<HTMLInputElement>("#url-input")!;
  const fetchBtn = document.querySelector<HTMLButtonElement>("#fetch-btn")!;
  const statusMsg = document.querySelector<HTMLParagraphElement>("#status-msg")!;
  const errorMsg = document.querySelector<HTMLParagraphElement>("#error-msg")!;
  const resultCard = document.querySelector<HTMLElement>("#result-card")!;
  const thumbnail = document.querySelector<HTMLImageElement>("#thumbnail")!;
  const videoTitle = document.querySelector<HTMLHeadingElement>("#video-title")!;
  const videoSub = document.querySelector<HTMLParagraphElement>("#video-sub")!;
  const modeSelect = document.querySelector<HTMLSelectElement>("#mode-select")!;
  const qualitySelect = document.querySelector<HTMLSelectElement>("#quality-select")!;
  const sizeLine = document.querySelector<HTMLParagraphElement>("#size-line")!;

  function getActiveOptions(): Array<VideoOption | AudioOption> {
    if (!currentInfo) return [];
    const mode = modeSelect.value as MediaMode;
    return mode === "audio" ? currentInfo.audio_options : currentInfo.video_options;
  }

  function updateSizeLine() {
    const options = getActiveOptions();
    if (options.length === 0) {
      sizeLine.textContent = "No formats available for this selection.";
      return;
    }
    const idx = Math.max(0, qualitySelect.selectedIndex);
    const selected = options[idx] ?? options[0];
    sizeLine.textContent = `Size: ${formatOptionSize(
      selected.size_bytes,
      selected.size_is_estimate
    )}`;
  }

  function populateQualityOptions() {
    const options = getActiveOptions();
    qualitySelect.innerHTML = "";
    if (options.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "No options available";
      qualitySelect.appendChild(opt);
      qualitySelect.disabled = true;
      updateSizeLine();
      return;
    }
    qualitySelect.disabled = false;
    let defaultIndex = 0;
    options.forEach((item, idx) => {
      const opt = document.createElement("option");
      opt.value = item.format_id;
      opt.textContent = item.label;
      if (item.is_default) {
        defaultIndex = idx;
      }
      qualitySelect.appendChild(opt);
    });
    qualitySelect.selectedIndex = defaultIndex;
    updateSizeLine();
  }

  function renderInfo(info: VideoInfo) {
    currentInfo = info;
    videoTitle.textContent = info.title;
    const subParts: string[] = [formatDuration(info.duration_seconds)];
    if (info.uploader) {
      subParts.unshift(info.uploader);
    }
    videoSub.textContent = subParts.join(" • ");

    if (info.thumbnail_url) {
      thumbnail.src = info.thumbnail_url;
      thumbnail.hidden = false;
    } else {
      thumbnail.removeAttribute("src");
      thumbnail.hidden = true;
    }

    modeSelect.value = "video";
    populateQualityOptions();
    resultCard.hidden = false;
  }

  modeSelect.addEventListener("change", () => {
    populateQualityOptions();
  });

  qualitySelect.addEventListener("change", () => {
    updateSizeLine();
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const url = urlInput.value.trim();
    errorMsg.hidden = true;
    errorMsg.textContent = "";
    resultCard.hidden = true;
    currentInfo = null;

    if (!url) {
      errorMsg.textContent = "Please enter a video URL.";
      errorMsg.hidden = false;
      return;
    }

    fetchBtn.disabled = true;
    statusMsg.textContent = "Fetching metadata...";
    statusMsg.hidden = false;

    try {
      const info = await invoke<VideoInfo>("get_video_info", { url });
      renderInfo(info);
    } catch (err) {
      errorMsg.textContent = typeof err === "string" ? err : String(err);
      errorMsg.hidden = false;
    } finally {
      fetchBtn.disabled = false;
      statusMsg.hidden = true;
    }
  });
});
