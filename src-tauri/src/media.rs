use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use tauri::{AppHandle, Manager};
use walkdir::WalkDir;

const MAX_MEDIA_ITEMS: usize = 50_000;
const VIDEO_EXTENSIONS: &[&str] = &["mp4", "avi", "mov", "mkv", "flv", "wmv", "webm", "m4v"];
const IMAGE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff", "avif",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
    Video,
    Image,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    pub id: String,
    pub path: String,
    pub name: String,
    pub extension: String,
    pub kind: MediaKind,
    pub size_bytes: u64,
    pub modified_at_ms: Option<u64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_ms: Option<u64>,
}

fn classify_extension(path: &Path) -> Option<(MediaKind, String)> {
    let extension = path.extension()?.to_str()?.to_ascii_lowercase();
    let kind = if VIDEO_EXTENSIONS.contains(&extension.as_str()) {
        MediaKind::Video
    } else if IMAGE_EXTENSIONS.contains(&extension.as_str()) {
        MediaKind::Image
    } else {
        return None;
    };
    Some((kind, extension))
}

fn canonical_media_item(root: &Path, path: &Path) -> Option<MediaItem> {
    let (kind, extension) = classify_extension(path)?;
    let canonical = dunce::canonicalize(path).ok()?;

    // Junctions and other reparse points must not escape the directory the user selected.
    if !canonical.starts_with(root) {
        return None;
    }

    let metadata = canonical.metadata().ok()?;
    if !metadata.is_file() {
        return None;
    }

    let modified_at_ms = metadata
        .modified()
        .ok()
        .and_then(|value| value.duration_since(UNIX_EPOCH).ok())
        .and_then(|value| u64::try_from(value.as_millis()).ok());

    let (width, height) = if kind == MediaKind::Image {
        imagesize::size(&canonical)
            .ok()
            .map(|size| {
                (
                    u32::try_from(size.width).ok(),
                    u32::try_from(size.height).ok(),
                )
            })
            .unwrap_or((None, None))
    } else {
        (None, None)
    };

    let canonical_string = canonical.to_string_lossy().into_owned();
    Some(MediaItem {
        id: canonical_string.clone(),
        path: canonical_string,
        name: canonical
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        extension,
        kind,
        size_bytes: metadata.len(),
        modified_at_ms,
        width,
        height,
        // Kept in the stable IPC shape. Duration probing belongs to the decode engine.
        duration_ms: None,
    })
}

fn scan(root: &Path) -> Result<Vec<MediaItem>, String> {
    let mut items = Vec::new();

    for entry in WalkDir::new(root)
        .follow_links(false)
        .max_open(32)
        .into_iter()
        .filter_map(Result::ok)
    {
        if entry.file_type().is_symlink() || !entry.file_type().is_file() {
            continue;
        }

        if let Some(item) = canonical_media_item(root, entry.path()) {
            items.push(item);
            if items.len() > MAX_MEDIA_ITEMS {
                return Err(format!(
                    "The selected folder contains more than {MAX_MEDIA_ITEMS} supported media files."
                ));
            }
        }
    }

    items.sort_unstable_by(|left, right| {
        left.path
            .to_ascii_lowercase()
            .cmp(&right.path.to_ascii_lowercase())
    });
    Ok(items)
}

fn validate_and_scan(path: String) -> Result<(PathBuf, Vec<MediaItem>), String> {
    let requested = PathBuf::from(path.trim());
    if requested.as_os_str().is_empty() {
        return Err("Select a media folder first.".into());
    }

    let root = dunce::canonicalize(&requested)
        .map_err(|error| format!("Could not open the selected folder: {error}"))?;
    if !root.is_dir() {
        return Err("The selected path is not a directory.".into());
    }

    let items = scan(&root)?;
    Ok((root, items))
}

#[tauri::command]
pub async fn scan_media_folder(app: AppHandle, path: String) -> Result<Vec<MediaItem>, String> {
    let (root, items) = tauri::async_runtime::spawn_blocking(move || validate_and_scan(path))
        .await
        .map_err(|error| format!("The media scan task failed: {error}"))??;
    app.asset_protocol_scope()
        .allow_directory(&root, true)
        .map_err(|error| format!("Could not authorize the selected media folder: {error}"))?;
    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_video_extensions_case_insensitively() {
        assert_eq!(
            classify_extension(Path::new("clip.WeBm")).map(|value| value.0),
            Some(MediaKind::Video)
        );
        assert_eq!(
            classify_extension(Path::new("clip.M4V")).map(|value| value.0),
            Some(MediaKind::Video)
        );
    }

    #[test]
    fn classifies_images_and_rejects_unrelated_files() {
        assert_eq!(
            classify_extension(Path::new("mask.PNG")).map(|value| value.0),
            Some(MediaKind::Image)
        );
        assert_eq!(classify_extension(Path::new("notes.txt")), None);
        assert_eq!(classify_extension(Path::new("no_extension")), None);
    }

    #[test]
    fn scan_returns_the_canonical_authorization_root() {
        let nonce = UNIX_EPOCH.elapsed().expect("clock after epoch").as_nanos();
        let directory =
            std::env::temp_dir().join(format!("glitchr-media-scan-{}-{nonce}", std::process::id()));
        std::fs::create_dir(&directory).expect("create test media directory");
        std::fs::write(directory.join("clip.mp4"), b"").expect("create test clip");

        let (canonical_root, items) =
            validate_and_scan(directory.to_string_lossy().into_owned()).expect("scan test media");

        assert_eq!(canonical_root, dunce::canonicalize(&directory).unwrap());
        assert_eq!(items.len(), 1);
        assert!(Path::new(&items[0].path).starts_with(&canonical_root));
        std::fs::remove_dir_all(directory).expect("remove test media directory");
    }
}
