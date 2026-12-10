use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

const RECORDING_DIRECTORY: &str = "glitchr-recordings";
const MAX_HEADER_BYTES: usize = 1024 * 1024;
const EBML_ID: u64 = 0x1A45_DFA3;
const SEGMENT_ID: u64 = 0x1853_8067;
const INFO_ID: u64 = 0x1549_A966;
const CLUSTER_ID: u64 = 0x1F43_B675;
const SEEK_HEAD_ID: u64 = 0x11_4D_9B_74;
const CRC32_ID: u64 = 0xBF;
const TIMECODE_SCALE_ID: u64 = 0x2A_D7_B1;
const DURATION_ID: u64 = 0x44_89;
const DEFAULT_TIMECODE_SCALE_NS: u64 = 1_000_000;

#[derive(Debug, Clone, Copy)]
struct Element {
    id: u64,
    id_start: usize,
    id_len: usize,
    size_start: usize,
    size_len: usize,
    data_start: usize,
    data_end: Option<usize>,
    size: Option<u64>,
}

struct RecordingHeader {
    segment: Element,
    info: Element,
    info_payload: Vec<u8>,
    duration_offset: Option<(usize, usize)>,
    timecode_scale_ns: u64,
    has_seek_head: bool,
}

#[tauri::command(rename_all = "camelCase")]
pub async fn finalize_recording(
    app: AppHandle,
    id: String,
    duration_ms: u64,
) -> Result<(), String> {
    if !valid_recording_id(&id) {
        return Err("Invalid recording ID.".into());
    }
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|error| format!("Could not resolve the recording cache: {error}"))?
        .join(RECORDING_DIRECTORY);
    tauri::async_runtime::spawn_blocking(move || finalize_file(&directory, &id, duration_ms))
        .await
        .map_err(|error| format!("Recording finalizer task failed: {error}"))?
        .map_err(|error| error.to_string())
}

pub(crate) fn valid_recording_id(id: &str) -> bool {
    id.strip_prefix("recording-").is_some_and(|suffix| {
        !suffix.is_empty()
            && suffix
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    })
}

fn finalize_file(directory: &Path, id: &str, duration_ms: u64) -> io::Result<()> {
    let path = directory.join(format!("{id}.webm"));
    let mut source = File::open(&path)?;
    let file_len = source.metadata()?.len();
    let mut prefix = Vec::with_capacity(MAX_HEADER_BYTES);
    Read::by_ref(&mut source)
        .take(MAX_HEADER_BYTES as u64)
        .read_to_end(&mut prefix)?;
    let header = parse_recording_header(&prefix, file_len)?;

    if duration_ms == 0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Recording duration must be greater than zero.",
        ));
    }
    let duration_ticks =
        duration_ms as f64 * DEFAULT_TIMECODE_SCALE_NS as f64 / header.timecode_scale_ns as f64;
    if !duration_ticks.is_finite() || duration_ticks <= 0.0 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid recording duration.",
        ));
    }

    let mut info_payload = header.info_payload.clone();
    if let Some((offset, width)) = header.duration_offset {
        match width {
            4 => info_payload[offset..offset + width]
                .copy_from_slice(&(duration_ticks as f32).to_be_bytes()),
            8 => {
                info_payload[offset..offset + width].copy_from_slice(&duration_ticks.to_be_bytes())
            }
            _ => unreachable!("duration element width is validated while parsing"),
        }
    } else {
        info_payload.extend_from_slice(&[0x44, 0x89, 0x88]);
        info_payload.extend_from_slice(&duration_ticks.to_be_bytes());
    }

    let encoded_info_size = encode_size(info_payload.len() as u64, None)?;
    let mut info_element =
        Vec::with_capacity(header.info.id_len + encoded_info_size.len() + info_payload.len());
    info_element.extend_from_slice(
        &prefix[header.info.id_start..header.info.id_start + header.info.id_len],
    );
    info_element.extend_from_slice(&encoded_info_size);
    info_element.extend_from_slice(&info_payload);

    let old_info_end = header
        .info
        .data_end
        .expect("Info element must have a known size");
    let old_info_len = old_info_end - header.info.id_start;
    let size_delta = info_element.len() as i128 - old_info_len as i128;
    if size_delta != 0 && header.segment.size.is_some() {
        return Err(invalid_data(
            "Cannot resize Info inside a known-size Segment without rewriting its indexes.",
        ));
    }
    if size_delta != 0 && header.has_seek_head {
        return Err(invalid_data(
            "Cannot resize Info when the Segment contains a SeekHead index.",
        ));
    }
    let segment_size = if let Some(old_size) = header.segment.size {
        let new_size = u64::try_from(old_size as i128 + size_delta)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Invalid Segment size."))?;
        Some(encode_size(new_size, Some(header.segment.size_len))?)
    } else {
        None
    };

    let mut output_prefix = Vec::with_capacity(prefix.len() + info_element.len() + 8);
    output_prefix.extend_from_slice(&prefix[..header.segment.size_start]);
    if let Some(encoded_segment_size) = segment_size {
        output_prefix.extend_from_slice(&encoded_segment_size);
    } else {
        output_prefix
            .extend_from_slice(&prefix[header.segment.size_start..header.segment.data_start]);
    }
    output_prefix.extend_from_slice(&prefix[header.segment.data_start..header.info.id_start]);
    output_prefix.extend_from_slice(&info_element);

    let temp_path = temporary_path(directory, id);
    let result = rewrite_to_temporary(
        &mut source,
        &temp_path,
        old_info_end as u64,
        file_len,
        &output_prefix,
    );
    if result.is_err() {
        let _ = fs::remove_file(&temp_path);
        return result;
    }

    // The temp file is in the same directory, so rename replaces the source atomically on supported filesystems.
    drop(source);
    if let Err(error) = replace_file(&temp_path, &path) {
        let _ = fs::remove_file(&temp_path);
        return Err(error);
    }
    Ok(())
}

fn temporary_path(directory: &Path, id: &str) -> PathBuf {
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    directory.join(format!(".{id}.{nonce}.webm.tmp"))
}

fn rewrite_to_temporary(
    source: &mut File,
    temp_path: &Path,
    suffix_offset: u64,
    file_len: u64,
    prefix: &[u8],
) -> io::Result<()> {
    source.seek(SeekFrom::Start(suffix_offset))?;
    let mut temp = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(temp_path)?;
    temp.write_all(prefix)?;
    io::copy(source, &mut temp)?;
    temp.flush()?;
    temp.sync_all()?;
    drop(temp);
    let expected_len = prefix
        .len()
        .checked_add(usize::try_from(file_len - suffix_offset).map_err(|_| {
            io::Error::new(io::ErrorKind::InvalidData, "Recording file is too large.")
        })?)
        .ok_or_else(|| {
            io::Error::new(io::ErrorKind::InvalidData, "Recording file size overflow.")
        })?;
    if fs::metadata(temp_path)?.len() != expected_len as u64 {
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "The finalized recording copy is incomplete.",
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn replace_file(temp_path: &Path, original_path: &Path) -> io::Result<()> {
    fs::rename(temp_path, original_path)
}

#[cfg(windows)]
fn replace_file(temp_path: &Path, original_path: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "Kernel32")]
    extern "system" {
        fn ReplaceFileW(
            replaced_file_name: *const u16,
            replacement_file_name: *const u16,
            backup_file_name: *const u16,
            replace_flags: u32,
            exclude: *mut std::ffi::c_void,
            reserved: *mut std::ffi::c_void,
        ) -> i32;
    }

    let original: Vec<u16> = original_path
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let temp: Vec<u16> = temp_path.as_os_str().encode_wide().chain(Some(0)).collect();
    // ReplaceFileW atomically replaces an existing destination on the same volume.
    let succeeded = unsafe {
        ReplaceFileW(
            original.as_ptr(),
            temp.as_ptr(),
            std::ptr::null(),
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if succeeded == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn parse_recording_header(prefix: &[u8], file_len: u64) -> io::Result<RecordingHeader> {
    let mut cursor = 0;
    let segment = loop {
        let element = parse_element(prefix, cursor)?;
        if element.id == SEGMENT_ID {
            break element;
        }
        if element.id != EBML_ID {
            return Err(invalid_data("Expected EBML header followed by Segment."));
        }
        cursor = element
            .data_end
            .ok_or_else(|| invalid_data("The EBML header has unknown size."))?;
    };
    let segment_end = segment
        .size
        .and_then(|size| (segment.data_start as u64).checked_add(size))
        .unwrap_or(file_len);
    if segment_end > file_len {
        return Err(invalid_data("Segment extends beyond the recording file."));
    }

    let mut cursor = segment.data_start;
    let mut has_seek_head = false;
    let info = loop {
        let element = parse_element(prefix, cursor)?;
        if element.id == INFO_ID {
            break element;
        }
        if element.id == SEEK_HEAD_ID {
            has_seek_head = true;
        }
        if element.id == CRC32_ID {
            return Err(invalid_data(
                "Cannot update a Segment with an existing CRC-32 checksum.",
            ));
        }
        if element.id == CLUSTER_ID || element.data_end.is_none() {
            return Err(invalid_data(
                "WebM Info is missing before the first Cluster.",
            ));
        }
        cursor = element.data_end.expect("checked above");
        if cursor as u64 >= segment_end {
            return Err(invalid_data("WebM Info was not found in the Segment."));
        }
    };
    let info_end = info.data_end.expect("Info element must have a known size");
    if info_end > prefix.len() || info_end > MAX_HEADER_BYTES {
        return Err(invalid_data("WebM Info header exceeds the 1 MiB limit."));
    }

    let mut scale = DEFAULT_TIMECODE_SCALE_NS;
    let mut duration = None;
    let mut info_payload = Vec::with_capacity(info_end - info.data_start);
    let mut child_cursor = info.data_start;
    while child_cursor < info_end {
        let child = parse_element(prefix, child_cursor)?;
        let child_end = child
            .data_end
            .ok_or_else(|| invalid_data("Unknown-sized element in WebM Info."))?;
        if child_end > info_end {
            return Err(invalid_data("WebM Info element has an invalid child size."));
        }
        match child.id {
            TIMECODE_SCALE_ID => {
                let size = child_end - child.data_start;
                if !(1..=8).contains(&size) {
                    return Err(invalid_data("Invalid WebM TimecodeScale."));
                }
                scale = read_uint(&prefix[child.data_start..child_end])?;
                if scale == 0 {
                    return Err(invalid_data("WebM TimecodeScale cannot be zero."));
                }
            }
            DURATION_ID => {
                if duration.is_some() {
                    return Err(invalid_data(
                        "WebM Info contains multiple Duration elements.",
                    ));
                }
                let size = child_end - child.data_start;
                if size != 4 && size != 8 {
                    return Err(invalid_data("Invalid WebM Duration element size."));
                }
                duration = Some((info_payload.len() + child.data_start - child.id_start, size));
            }
            _ => {}
        }
        // Info's CRC-32 covers its children. Since Duration changes, remove the
        // checksum instead of emitting a file with a known-stale CRC.
        if child.id != CRC32_ID {
            info_payload.extend_from_slice(&prefix[child.id_start..child_end]);
        }
        child_cursor = child_end;
    }

    Ok(RecordingHeader {
        segment,
        info,
        info_payload,
        duration_offset: duration,
        timecode_scale_ns: scale,
        has_seek_head,
    })
}

fn parse_element(bytes: &[u8], offset: usize) -> io::Result<Element> {
    let (id, id_len, _) = read_vint(bytes, offset, true)?;
    let size_start = offset + id_len;
    let (size, size_len, unknown_size) = read_vint(bytes, size_start, false)?;
    let data_start = size_start + size_len;
    let size = (!unknown_size).then_some(size);
    let data_end = match size {
        Some(size) => {
            let end = (data_start as u64)
                .checked_add(size)
                .and_then(|end| usize::try_from(end).ok())
                .ok_or_else(|| invalid_data("EBML element size overflow."))?;
            Some(end)
        }
        None => None,
    };
    Ok(Element {
        id,
        id_start: offset,
        id_len,
        size_start,
        size_len,
        data_start,
        data_end,
        size,
    })
}

fn read_vint(bytes: &[u8], offset: usize, identifier: bool) -> io::Result<(u64, usize, bool)> {
    let first = *bytes
        .get(offset)
        .ok_or_else(|| invalid_data("Truncated EBML variable integer."))?;
    if first == 0 {
        return Err(invalid_data("Invalid EBML variable integer."));
    }
    let len = first.leading_zeros() as usize + 1;
    let max_len = if identifier { 4 } else { 8 };
    if len > max_len || offset + len > bytes.len() {
        return Err(invalid_data("Invalid EBML variable integer width."));
    }
    let mut value = if identifier {
        first as u64
    } else {
        let mask = if len == 8 { 0 } else { 0xFF_u8 >> len };
        (first & mask) as u64
    };
    for byte in &bytes[offset + 1..offset + len] {
        value = (value << 8) | *byte as u64;
    }
    let unknown_size = !identifier && value == ((1_u64 << (7 * len)) - 1);
    Ok((value, len, unknown_size))
}

fn encode_size(value: u64, preferred_width: Option<usize>) -> io::Result<Vec<u8>> {
    let width = preferred_width.unwrap_or_else(|| {
        (1..=8)
            .find(|width| value < ((1_u64 << (7 * width)) - 1))
            .unwrap_or(8)
    });
    if !(1..=8).contains(&width) || value >= ((1_u64 << (7 * width)) - 1) {
        return Err(invalid_data(
            "EBML element size does not fit its variable integer.",
        ));
    }
    let mut bytes = vec![0_u8; width];
    let mut remaining = value;
    for byte in bytes.iter_mut().rev() {
        *byte = remaining as u8;
        remaining >>= 8;
    }
    if remaining != 0 {
        return Err(invalid_data("EBML element size overflow."));
    }
    bytes[0] |= 1 << (8 - width);
    Ok(bytes)
}

fn read_uint(bytes: &[u8]) -> io::Result<u64> {
    bytes.iter().try_fold(0_u64, |value, byte| {
        value
            .checked_mul(256)
            .and_then(|value| value.checked_add(*byte as u64))
            .ok_or_else(|| invalid_data("EBML integer overflow."))
    })
}

fn invalid_data(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_directory() -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "glitchr-recording-finalizer-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir(&path).expect("create test directory");
        path
    }

    fn element(id: &[u8], payload: &[u8]) -> Vec<u8> {
        assert!(payload.len() < 127);
        let mut bytes = id.to_vec();
        bytes.push(0x80 | payload.len() as u8);
        bytes.extend_from_slice(payload);
        bytes
    }

    fn fixture(known_segment_size: bool, existing_duration: bool, include_crc: bool) -> Vec<u8> {
        let mut ebml = vec![0x1A, 0x45, 0xDF, 0xA3, 0x80];
        let mut info_payload = element(&[0x2A, 0xD7, 0xB1], &[0x0F, 0x42, 0x40]);
        if include_crc {
            info_payload.extend(element(&[0xBF], &[0, 0, 0, 0]));
        }
        info_payload.extend(element(&[0x4D, 0x80], b"test"));
        if existing_duration {
            info_payload.extend(element(&[0x44, 0x89], &1.0_f64.to_be_bytes()));
        }
        let info = element(&[0x15, 0x49, 0xA9, 0x66], &info_payload);
        let cluster = element(
            &[0x1F, 0x43, 0xB6, 0x75],
            &[0xE7, 0x81, 0x00, 0xA3, 0x81, 0x00],
        );
        let segment_payload_len = info.len() + cluster.len();
        ebml.extend_from_slice(&[0x18, 0x53, 0x80, 0x67]);
        if known_segment_size {
            assert!(segment_payload_len < 127);
            ebml.push(0x80 | segment_payload_len as u8);
        } else {
            ebml.push(0xFF);
        }
        ebml.extend(info);
        ebml.extend(cluster);
        ebml.extend(std::iter::repeat_n(0x55, 64 * 1024));
        ebml
    }

    fn write_fixture(directory: &Path, bytes: &[u8]) -> PathBuf {
        let path = directory.join("recording-test.webm");
        fs::write(&path, bytes).expect("write fixture");
        path
    }

    fn read_duration(bytes: &[u8]) -> f64 {
        let header = parse_recording_header(bytes, bytes.len() as u64).expect("parse header");
        let (offset, width) = header.duration_offset.expect("Duration element");
        assert_eq!(width, 8);
        f64::from_be_bytes(
            header.info_payload[offset..offset + width]
                .try_into()
                .expect("eight-byte Duration"),
        )
    }

    #[test]
    fn adds_duration_and_preserves_every_byte_after_info() {
        let directory = test_directory();
        let original = fixture(false, false, false);
        let path = write_fixture(&directory, &original);
        let old_header = parse_recording_header(&original, original.len() as u64).unwrap();
        let old_info_end = old_header.info.data_end.unwrap();

        finalize_file(&directory, "recording-test", 2_224).expect("finalize fixture");

        let finalized = fs::read(&path).expect("read finalized fixture");
        let new_header = parse_recording_header(&finalized, finalized.len() as u64).unwrap();
        let new_info_end = new_header.info.data_end.unwrap();
        assert_eq!(read_duration(&finalized), 2_224.0);
        assert_eq!(&original[old_info_end..], &finalized[new_info_end..]);
        fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[test]
    fn removes_stale_info_crc_and_patches_known_size_duration_in_place() {
        let directory = test_directory();
        let original = fixture(true, true, false);
        let path = write_fixture(&directory, &original);
        let original_len = original.len();
        let original_header = parse_recording_header(&original, original_len as u64).unwrap();
        let old_info_end = original_header.info.data_end.unwrap();

        finalize_file(&directory, "recording-test", 58_557).expect("patch existing Duration");

        let finalized = fs::read(&path).expect("read finalized fixture");
        let new_header = parse_recording_header(&finalized, finalized.len() as u64).unwrap();
        assert_eq!(finalized.len(), original_len);
        assert_eq!(read_duration(&finalized), 58_557.0);
        assert_eq!(
            &original[old_info_end..],
            &finalized[new_header.info.data_end.unwrap()..]
        );
        fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[test]
    fn refuses_size_change_in_known_segment_without_touching_original() {
        let directory = test_directory();
        let original = fixture(true, false, false);
        let path = write_fixture(&directory, &original);

        let result = finalize_file(&directory, "recording-test", 2_224);

        assert!(result.is_err());
        assert_eq!(fs::read(&path).expect("read original fixture"), original);
        fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[test]
    fn removes_info_crc_when_adding_duration_to_unknown_segment() {
        let directory = test_directory();
        let original = fixture(false, false, true);
        let path = write_fixture(&directory, &original);

        finalize_file(&directory, "recording-test", 1_000).expect("finalize fixture");

        let finalized = fs::read(&path).expect("read finalized fixture");
        let header = parse_recording_header(&finalized, finalized.len() as u64).unwrap();
        let mut cursor = header.info.data_start;
        let mut found_crc = false;
        while cursor < header.info.data_end.unwrap() {
            let child = parse_element(&finalized, cursor).unwrap();
            found_crc |= child.id == CRC32_ID;
            cursor = child.data_end.unwrap();
        }
        assert!(!found_crc);
        assert_eq!(read_duration(&finalized), 1_000.0);
        fs::remove_dir_all(directory).expect("remove test directory");
    }

    #[test]
    fn validates_recording_ids_before_using_them_as_paths() {
        assert!(valid_recording_id("recording-123-ab_cd"));
        assert!(!valid_recording_id("../recording-123"));
        assert!(!valid_recording_id("recording-"));
        assert!(!valid_recording_id("recording-../outside"));
    }

    #[test]
    fn parses_eight_byte_ebml_size_vints_without_panicking() {
        let bytes = [0x01, 0, 0, 0, 0, 0, 0, 1];
        assert_eq!(read_vint(&bytes, 0, false).unwrap(), (1, 8, false));

        let unknown = [0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF];
        assert_eq!(
            read_vint(&unknown, 0, false).unwrap(),
            ((1_u64 << 56) - 1, 8, true)
        );
    }
}
