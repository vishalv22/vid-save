# vid-save — Metadata Contract

This document defines the normalized JSON contract returned by the Rust Tauri command `get_video_info(url)` (and reused later by the Native Messaging host and browser extension popup).

## Top-Level Object (`VideoInfo`)

| Field | Type | Description |
| --- | --- | --- |
| `id` | `string` | Extractor video ID. |
| `title` | `string` | Video title (falls back to `id` if missing). |
| `uploader` | `string \| null` | Uploader or channel name, if available. |
| `duration_seconds` | `number \| null` | Duration in seconds (`null` if unavailable). |
| `thumbnail_url` | `string \| null` | Best thumbnail URL (`null` if unavailable). |
| `webpage_url` | `string` | Canonical video webpage URL. |
| `extractor` | `string \| null` | Source extractor name (e.g., `"Youtube"`). |
| `video_options` | `VideoOption[]` | Usable video qualities, sorted best-first, deduplicated by `height + fps + container`. |
| `audio_options` | `AudioOption[]` | Usable audio-only qualities, bucketed to at most 5 general sizes near `320`, `192`, `128`, `96`, and `64` kbps, sorted best-first, with no duplicates. |

## `VideoOption`

| Field | Type | Description |
| --- | --- | --- |
| `format_id` | `string` | yt-dlp video format ID. |
| `label` | `string` | Display label, e.g. `"1080p60 MP4"` or `"720p MP4"` (FPS suffix shown when `fps > 30`). |
| `height` | `number` | Video height in pixels. |
| `fps` | `number \| null` | Rounded frames per second, if reported. |
| `container` | `string` | Lowercase container extension (e.g., `"mp4"`, `"webm"`). |
| `has_audio` | `boolean` | `true` for progressive formats that already include audio. |
| `audio_format_id` | `string \| null` | Best compatible audio-only format ID to merge later; `null` when `has_audio` is `true` or no audio stream is available. |
| `size_bytes` | `number \| null` | Exact or combined estimated size in bytes; `null` if unknown (never invented). |
| `size_is_estimate` | `boolean` | `true` when derived from `filesize_approx` or combined video + audio pairing; `false` when exact or `size_bytes` is `null`. |
| `is_default` | `boolean` | `true` only for the first (best) option. |

## `AudioOption`

| Field | Type | Description |
| --- | --- | --- |
| `format_id` | `string` | yt-dlp audio format ID. |
| `label` | `string` | Display label, e.g. `"160 kbps WebM"` or `"128 kbps M4A"`. |
| `bitrate_kbps` | `number` | Rounded average audio bitrate in kbps (`0` if omitted). |
| `container` | `string` | Lowercase container extension (e.g., `"m4a"`, `"webm"`). |
| `size_bytes` | `number \| null` | Exact or approximate size in bytes; `null` if unknown (never invented). |
| `size_is_estimate` | `boolean` | `true` when derived from `filesize_approx`; `false` when exact or `size_bytes` is `null`. |
| `is_default` | `boolean` | `true` only for the first (best) option. |

## Normalization Rules

- **URL validation:** Only `http://` and `https://` URLs with a non-empty host are allowed.
- **Unusable formats skipped:** Storyboards (`mhtml`, format note containing `storyboard`), image/subtitle formats, and formats with neither a usable video stream (`vcodec != "none"` and `height > 0`) nor a usable audio stream (`acodec != "none"`).
- **MP4 preference over WebM:** When both `mp4` and `webm` exist at the same `height + fps`, only `mp4` is kept. `webm` is kept only when no `mp4` exists at that quality.
- **Minimum resolution filter:** Video options below `360p` are hidden whenever at least one option at `360p` or higher exists.
- **Windows compatibility preference:** On equal quality ties, video prefers `mp4` > `mov` > `mkv` > `webm` > other, and audio prefers `m4a` > `mp3` > `mp4` > `aac` > `ogg` > `opus` > `webm` > other.
- **Audio bucketing (max 5 options):** After deduplicating audio-only formats by `bitrate_kbps + container`, options are assigned to their nearest target bucket in `[320, 192, 128, 96, 64]` kbps (ties go to the higher target). Each non-empty bucket keeps one format closest to that target, preferring `m4a` over other containers when within `8` kbps of the nearest candidate in the bucket. Results are sorted high-to-low with `is_default: true` only on the first item. If fewer buckets match, only the matching options are returned. Video-only audio pairing still runs against the full deduplicated audio list before bucketing, so video options remain unchanged.
- **Structured popup fields:** The extension popup reads `height`, `fps`, `bitrate_kbps`, and lowercase `container` directly (never parsing `label`) to build row labels and chips (`4K` for `2160`, `2K` for `1440`, `fps` chip when `fps > 30`, and `.ext` chip). `label` is retained for desktop/job compatibility.
- **Audio pairing:** Video-only formats pair with the best compatible audio format (`mp4`/`mov` → prefer `m4a`/`mp4`/`aac`; `webm` → prefer `webm`/`opus`/`ogg`; fallback to best overall audio) from the full deduplicated audio list.
- **Size calculation:**
  - Single format prefers `filesize` (`size_is_estimate: false`), then `filesize_approx` (`size_is_estimate: true`), else `null`.
  - When a video-only format is paired with an audio format, both sizes must be known to report their sum (`size_is_estimate: true`). If either is missing, `size_bytes` is `null` and `size_is_estimate` is `false`.

## Example

```json
{
  "id": "sample123",
  "title": "Sample Test Video",
  "uploader": "Test Channel",
  "duration_seconds": 125.5,
  "thumbnail_url": "https://example.com/thumb.jpg",
  "webpage_url": "https://example.com/watch?v=sample123",
  "extractor": "youtube",
  "video_options": [
    {
      "format_id": "299",
      "label": "1080p60 MP4",
      "height": 1080,
      "fps": 60,
      "container": "mp4",
      "has_audio": false,
      "audio_format_id": "140",
      "size_bytes": 41600000,
      "size_is_estimate": true,
      "is_default": true
    },
    {
      "format_id": "22",
      "label": "720p MP4",
      "height": 720,
      "fps": 30,
      "container": "mp4",
      "has_audio": true,
      "audio_format_id": null,
      "size_bytes": 15000000,
      "size_is_estimate": false,
      "is_default": false
    }
  ],
  "audio_options": [
    {
      "format_id": "251",
      "label": "160 kbps WebM",
      "bitrate_kbps": 160,
      "container": "webm",
      "size_bytes": 2000000,
      "size_is_estimate": true,
      "is_default": true
    },
    {
      "format_id": "140",
      "label": "128 kbps M4A",
      "bitrate_kbps": 128,
      "container": "m4a",
      "size_bytes": 1600000,
      "size_is_estimate": false,
      "is_default": false
    }
  ]
}
```
