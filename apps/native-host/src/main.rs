use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::{self, ErrorKind, Read, Write};

const HOST_NAME: &str = "com.vidsave.host";
const HOST_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Guard limit for incoming extension -> host messages (requests are tiny).
const MAX_INCOMING_MESSAGE_BYTES: usize = 64 * 1024;

/// Chrome's strict maximum size for host -> extension messages (1 MB).
const MAX_OUTGOING_MESSAGE_BYTES: usize = 1024 * 1024;

#[derive(Debug, Deserialize)]
struct IncomingMessage {
    id: String,
    #[serde(rename = "type")]
    msg_type: String,
    #[serde(default)]
    url: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
struct OutgoingMessage {
    id: String,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl OutgoingMessage {
    fn success(id: String, result: Value) -> Self {
        Self {
            id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    fn error(id: String, message: impl Into<String>) -> Self {
        Self {
            id,
            ok: false,
            result: None,
            error: Some(message.into()),
        }
    }
}

/// Reads a single Chrome Native Messaging frame (4-byte LE length + UTF-8 JSON bytes).
/// Returns `Ok(None)` on clean EOF at the start of a frame.
fn read_message<R: Read>(reader: &mut R) -> io::Result<Option<Vec<u8>>> {
    let mut len_buf = [0u8; 4];
    match reader.read_exact(&mut len_buf) {
        Ok(()) => {}
        Err(e) if e.kind() == ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }

    let len = u32::from_le_bytes(len_buf) as usize;
    if len == 0 {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            "Received empty native message.",
        ));
    }
    if len > MAX_INCOMING_MESSAGE_BYTES {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            format!(
                "Incoming message length {len} exceeds maximum allowed {MAX_INCOMING_MESSAGE_BYTES} bytes."
            ),
        ));
    }

    let mut payload = vec![0u8; len];
    reader.read_exact(&mut payload)?;
    Ok(Some(payload))
}

/// Encodes a message into its framed bytes (4-byte LE length + JSON body),
/// enforcing Chrome's 1 MB host-to-extension message limit.
fn encode_message_with_limit(msg: &OutgoingMessage, max_bytes: usize) -> Result<Vec<u8>, String> {
    let body = serde_json::to_vec(msg)
        .map_err(|e| format!("Failed to serialize response: {e}"))?;
    if body.len() > max_bytes {
        return Err(format!(
            "Outgoing message size {} exceeds limit of {} bytes.",
            body.len(),
            max_bytes
        ));
    }
    let len = u32::try_from(body.len())
        .map_err(|_| "Outgoing message length overflow.".to_string())?;
    let mut frame = Vec::with_capacity(4 + body.len());
    frame.extend_from_slice(&len.to_le_bytes());
    frame.extend_from_slice(&body);
    Ok(frame)
}

/// Writes a framed message to `writer`. If an `ok: true` payload exceeds Chrome's
/// 1 MB limit, replaces it with an `ok: false` error frame carrying the same `id`.
fn write_response<W: Write>(writer: &mut W, msg: OutgoingMessage) -> io::Result<()> {
    let frame = match encode_message_with_limit(&msg, MAX_OUTGOING_MESSAGE_BYTES) {
        Ok(bytes) => bytes,
        Err(_) => {
            let fallback = OutgoingMessage::error(
                msg.id,
                "Metadata response exceeded Chrome's 1 MB native messaging limit.",
            );
            encode_message_with_limit(&fallback, MAX_OUTGOING_MESSAGE_BYTES)
                .map_err(|e| io::Error::new(ErrorKind::InvalidData, e))?
        }
    };
    writer.write_all(&frame)?;
    writer.flush()
}

/// Handles one raw JSON request payload without ever panicking.
fn handle_raw_request<F>(raw: &[u8], fetcher: F) -> OutgoingMessage
where
    F: FnOnce(&str) -> Result<vid_save_core::VideoInfo, String>,
{
    let req: IncomingMessage = match serde_json::from_slice(raw) {
        Ok(parsed) => parsed,
        Err(e) => {
            // Best-effort extraction of `id` so the caller can correlate errors.
            let id = serde_json::from_slice::<Value>(raw)
                .ok()
                .and_then(|v| v.get("id").and_then(Value::as_str).map(ToOwned::to_owned))
                .unwrap_or_default();
            return OutgoingMessage::error(id, format!("Malformed request JSON: {e}"));
        }
    };

    match req.msg_type.as_str() {
        "ping" => OutgoingMessage::success(
            req.id,
            json!({
                "host": HOST_NAME,
                "version": HOST_VERSION,
            }),
        ),
        "get_video_info" => {
            let Some(url) = req.url.as_deref() else {
                return OutgoingMessage::error(
                    req.id,
                    "Missing required 'url' field for get_video_info.",
                );
            };
            match fetcher(url) {
                Ok(info) => match serde_json::to_value(info) {
                    Ok(value) => OutgoingMessage::success(req.id, value),
                    Err(e) => OutgoingMessage::error(
                        req.id,
                        format!("Failed to serialize video info: {e}"),
                    ),
                },
                Err(err) => OutgoingMessage::error(req.id, err),
            }
        }
        other => OutgoingMessage::error(req.id, format!("Unknown message type: {other}")),
    }
}

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = io::BufReader::new(stdin.lock());
    let mut writer = io::BufWriter::new(stdout.lock());

    loop {
        let payload = match read_message(&mut reader) {
            Ok(Some(bytes)) => bytes,
            Ok(None) => break, // stdin closed cleanly
            Err(e) => {
                // Only write protocol messages to stdout; diagnostics go to stderr.
                eprintln!("[vid-save-host] protocol read error: {e}");
                let _ = write_response(
                    &mut writer,
                    OutgoingMessage::error(String::new(), format!("Protocol error: {e}")),
                );
                break;
            }
        };

        let response = handle_raw_request(&payload, vid_save_core::fetch_video_info_sync);
        if let Err(e) = write_response(&mut writer, response) {
            eprintln!("[vid-save-host] protocol write error: {e}");
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn frame_raw(bytes: &[u8]) -> Vec<u8> {
        let mut buf = Vec::with_capacity(4 + bytes.len());
        buf.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        buf.extend_from_slice(bytes);
        buf
    }

    #[test]
    fn framing_round_trip() {
        let msg = OutgoingMessage::success("req-1".to_string(), json!({ "hello": "world" }));
        let encoded = encode_message_with_limit(&msg, MAX_OUTGOING_MESSAGE_BYTES)
            .expect("should encode");

        let mut cursor = Cursor::new(encoded);
        let decoded = read_message(&mut cursor)
            .expect("should read")
            .expect("should contain frame");
        let parsed: Value = serde_json::from_slice(&decoded).expect("valid json");
        assert_eq!(parsed["id"], "req-1");
        assert_eq!(parsed["ok"], true);
        assert_eq!(parsed["result"]["hello"], "world");

        // Next read hits clean EOF
        assert_eq!(read_message(&mut cursor).expect("eof ok"), None);
    }

    #[test]
    fn read_message_rejects_empty_and_oversized_frames() {
        let zero = 0u32.to_le_bytes().to_vec();
        assert!(read_message(&mut Cursor::new(zero)).is_err());

        let huge = ((MAX_INCOMING_MESSAGE_BYTES as u32) + 1).to_le_bytes().to_vec();
        assert!(read_message(&mut Cursor::new(huge)).is_err());
    }

    #[test]
    fn read_message_handles_clean_eof_and_truncated_body() {
        assert_eq!(read_message(&mut Cursor::new(Vec::<u8>::new())).unwrap(), None);

        let mut truncated = Vec::new();
        truncated.extend_from_slice(&10u32.to_le_bytes());
        truncated.extend_from_slice(b"abc");
        assert!(read_message(&mut Cursor::new(truncated)).is_err());
    }

    #[test]
    fn encode_guard_rejects_oversized_outgoing_message() {
        let big = "x".repeat(200);
        let msg = OutgoingMessage::success("big-1".to_string(), json!({ "data": big }));
        assert!(encode_message_with_limit(&msg, 100).is_err());
    }

    #[test]
    fn write_response_replaces_oversized_payload_with_error_frame() {
        let huge = "a".repeat(MAX_OUTGOING_MESSAGE_BYTES + 10);
        let msg = OutgoingMessage::success("huge-1".to_string(), json!({ "blob": huge }));
        let mut out = Vec::new();
        write_response(&mut out, msg).expect("fallback frame should write");

        let mut cursor = Cursor::new(out);
        let decoded = read_message(&mut cursor).unwrap().unwrap();
        let parsed: Value = serde_json::from_slice(&decoded).unwrap();
        assert_eq!(parsed["id"], "huge-1");
        assert_eq!(parsed["ok"], false);
        assert!(parsed["error"].as_str().unwrap().contains("1 MB"));
    }

    #[test]
    fn ping_returns_host_name_and_version() {
        let raw = br#"{"id":"p1","type":"ping"}"#;
        let resp = handle_raw_request(raw, |_| unreachable!("fetcher must not run for ping"));
        assert_eq!(resp.id, "p1");
        assert!(resp.ok);
        let result = resp.result.unwrap();
        assert_eq!(result["host"], HOST_NAME);
        assert_eq!(result["version"], HOST_VERSION);
    }

    #[test]
    fn unknown_type_and_malformed_json_return_errors() {
        let unknown = br#"{"id":"u1","type":"explode"}"#;
        let resp = handle_raw_request(unknown, |_| unreachable!());
        assert_eq!(resp.id, "u1");
        assert!(!resp.ok);
        assert!(resp.error.unwrap().contains("Unknown message type"));

        let bad = br#"{"id":"m1","type":"#;
        let resp = handle_raw_request(bad, |_| unreachable!());
        assert!(!resp.ok);
        assert!(resp.error.unwrap().contains("Malformed request JSON"));
    }

    #[test]
    fn get_video_info_handles_missing_url_and_mocked_success() {
        let missing = br#"{"id":"g1","type":"get_video_info"}"#;
        let resp = handle_raw_request(missing, |_| unreachable!());
        assert_eq!(resp.id, "g1");
        assert!(!resp.ok);
        assert!(resp.error.unwrap().contains("Missing required 'url'"));

        let valid = br#"{"id":"g2","type":"get_video_info","url":"https://example.com/v"}"#;
        let resp = handle_raw_request(valid, |url| {
            assert_eq!(url, "https://example.com/v");
            Ok(vid_save_core::VideoInfo {
                id: "v1".to_string(),
                title: "Test".to_string(),
                uploader: None,
                duration_seconds: Some(42.0),
                thumbnail_url: None,
                webpage_url: url.to_string(),
                extractor: Some("example".to_string()),
                video_options: vec![],
                audio_options: vec![],
            })
        });
        assert_eq!(resp.id, "g2");
        assert!(resp.ok);
        assert_eq!(resp.result.unwrap()["title"], "Test");
    }

    #[test]
    fn read_message_reads_framed_bytes() {
        let framed = frame_raw(br#"{"id":"x","type":"ping"}"#);
        let got = read_message(&mut Cursor::new(framed)).unwrap().unwrap();
        assert_eq!(got, br#"{"id":"x","type":"ping"}"#);
    }
}
