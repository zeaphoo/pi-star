//! 桌面壳原生 WebView 预览截图：参数校验、平台快照、裁剪编码与剪贴板。
//!
//! 命令只接受来自 `main` 窗口的 CSS 像素矩形与 viewport 尺寸，读取主 WebView
//! 可见像素后按“快照像素 ÷ viewport CSS 尺寸”裁剪并编码为 PNG；错误只返回
//! 稳定错误码，平台细节写日志，不向页面暴露系统路径或错误详情。

use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::time::Duration;

use base64::Engine as _;
use image::RgbaImage;
use serde::{Deserialize, Serialize};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as platform;

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows as platform;

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as platform;

#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
mod unsupported;
#[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
use unsupported as platform;

const CAPTURE_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_DIMENSION: u32 = 8192;
const MAX_PNG_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureViewport {
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureRequest {
    pub rect: CaptureRect,
    pub viewport: CaptureViewport,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureResponse {
    pub png_base64: String,
    pub width: u32,
    pub height: u32,
    pub clipboard_copied: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CaptureError {
    InvalidRequest,
    WindowUnavailable,
    #[allow(dead_code)]
    PlatformUnsupported,
    CaptureFailed,
    ImageTooLarge,
}

impl CaptureError {
    pub(crate) const fn code(self) -> &'static str {
        match self {
            Self::InvalidRequest => "invalid-request",
            Self::WindowUnavailable => "window-unavailable",
            Self::PlatformUnsupported => "platform-unsupported",
            Self::CaptureFailed => "capture-failed",
            Self::ImageTooLarge => "image-too-large",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct CropRegion {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

pub(crate) struct ProcessedCapture {
    pub png: Vec<u8>,
    pub rgba: RgbaImage,
    pub width: u32,
    pub height: u32,
}

/// 手动反序列化并校验页面传来的请求。
pub(crate) fn decode_request(value: serde_json::Value) -> Result<CaptureRequest, CaptureError> {
    let request: CaptureRequest = serde_json::from_value(value).map_err(|error| {
        eprintln!("preview_capture: 请求格式无效：{error}");
        CaptureError::InvalidRequest
    })?;
    validate_request(&request)?;
    Ok(request)
}

/// 校验所有数值有限、viewport 为正、矩形尺寸至少 1 且完全落在 viewport 内。
pub(crate) fn validate_request(request: &CaptureRequest) -> Result<(), CaptureError> {
    let CaptureRequest { rect, viewport } = request;
    let values = [
        rect.x,
        rect.y,
        rect.width,
        rect.height,
        viewport.width,
        viewport.height,
    ];
    if !values.iter().all(|value| value.is_finite()) {
        eprintln!("preview_capture: 请求包含非有限数值");
        return Err(CaptureError::InvalidRequest);
    }
    if viewport.width <= 0.0 || viewport.height <= 0.0 {
        eprintln!("preview_capture: viewport 尺寸必须为正");
        return Err(CaptureError::InvalidRequest);
    }
    if rect.x < 0.0 || rect.y < 0.0 {
        eprintln!("preview_capture: 矩形原点不能为负");
        return Err(CaptureError::InvalidRequest);
    }
    if rect.width < 1.0 || rect.height < 1.0 {
        eprintln!("preview_capture: 矩形宽高至少为 1");
        return Err(CaptureError::InvalidRequest);
    }
    if rect.x + rect.width > viewport.width || rect.y + rect.height > viewport.height {
        eprintln!("preview_capture: 矩形超出 viewport");
        return Err(CaptureError::InvalidRequest);
    }
    Ok(())
}

pub(crate) fn ensure_main_label(label: &str) -> Result<(), CaptureError> {
    if label == crate::window::MAIN {
        Ok(())
    } else {
        eprintln!("preview_capture: 拒绝非主窗口的截图请求");
        Err(CaptureError::InvalidRequest)
    }
}

pub(crate) fn ensure_window_available(visible: bool, minimized: bool) -> Result<(), CaptureError> {
    if visible && !minimized {
        Ok(())
    } else {
        eprintln!("preview_capture: 主窗口不可见或已最小化");
        Err(CaptureError::WindowUnavailable)
    }
}

fn round_clamp(value: f64, min: f64, max: f64) -> f64 {
    if !value.is_finite() {
        return min;
    }
    value.round().clamp(min, max)
}

/// 将 CSS 像素矩形按“快照像素尺寸 ÷ viewport CSS 尺寸”映射并裁剪到图像边界。
pub(crate) fn crop_geometry(
    snapshot_width: u32,
    snapshot_height: u32,
    request: &CaptureRequest,
) -> Result<CropRegion, CaptureError> {
    validate_request(request)?;
    if snapshot_width == 0 || snapshot_height == 0 {
        eprintln!("preview_capture: 平台快照尺寸为空");
        return Err(CaptureError::CaptureFailed);
    }

    let scale_x = snapshot_width as f64 / request.viewport.width;
    let scale_y = snapshot_height as f64 / request.viewport.height;
    if !scale_x.is_finite() || !scale_y.is_finite() || scale_x <= 0.0 || scale_y <= 0.0 {
        eprintln!("preview_capture: 快照缩放比例无效");
        return Err(CaptureError::CaptureFailed);
    }

    let max_x = (snapshot_width - 1) as f64;
    let max_y = (snapshot_height - 1) as f64;
    let x = round_clamp(request.rect.x * scale_x, 0.0, max_x) as u32;
    let y = round_clamp(request.rect.y * scale_y, 0.0, max_y) as u32;
    let mut width = round_clamp(request.rect.width * scale_x, 1.0, snapshot_width as f64) as u32;
    let mut height = round_clamp(request.rect.height * scale_y, 1.0, snapshot_height as f64) as u32;

    if width > snapshot_width - x {
        width = snapshot_width - x;
    }
    if height > snapshot_height - y {
        height = snapshot_height - y;
    }
    width = width.max(1);
    height = height.max(1);

    check_dimensions(width, height)?;
    Ok(CropRegion {
        x,
        y,
        width,
        height,
    })
}

pub(crate) fn check_dimensions(width: u32, height: u32) -> Result<(), CaptureError> {
    if width == 0 || height == 0 {
        eprintln!("preview_capture: 输出图像尺寸为空");
        return Err(CaptureError::CaptureFailed);
    }
    if width > MAX_DIMENSION || height > MAX_DIMENSION {
        eprintln!("preview_capture: 输出图像单边超过 {MAX_DIMENSION} px：{width}x{height}");
        return Err(CaptureError::ImageTooLarge);
    }
    Ok(())
}

pub(crate) fn check_png_size(length: usize) -> Result<(), CaptureError> {
    if length > MAX_PNG_BYTES {
        eprintln!("preview_capture: PNG 超过 {MAX_PNG_BYTES} 字节上限：{length}");
        return Err(CaptureError::ImageTooLarge);
    }
    Ok(())
}

pub(crate) fn encode_rgba_png(rgba: &RgbaImage) -> Result<Vec<u8>, CaptureError> {
    let mut png = Vec::new();
    let encoder = image::codecs::png::PngEncoder::new(&mut png);
    image::ImageEncoder::write_image(
        encoder,
        rgba.as_raw(),
        rgba.width(),
        rgba.height(),
        image::ExtendedColorType::Rgba8,
    )
    .map_err(|error| {
        eprintln!("preview_capture: PNG 编码失败：{error}");
        CaptureError::CaptureFailed
    })?;
    Ok(png)
}

/// 解码平台快照（PNG/TIFF/JPEG）、按请求裁剪并统一重编码为 PNG。
pub(crate) fn process_snapshot(
    snapshot: &[u8],
    request: &CaptureRequest,
) -> Result<ProcessedCapture, CaptureError> {
    validate_request(request)?;
    let image = image::load_from_memory(snapshot).map_err(|error| {
        eprintln!("preview_capture: 解码平台快照失败：{error}");
        CaptureError::CaptureFailed
    })?;
    let region = crop_geometry(image.width(), image.height(), request)?;
    let rgba = image
        .crop_imm(region.x, region.y, region.width, region.height)
        .to_rgba8();
    check_dimensions(rgba.width(), rgba.height())?;

    let png = encode_rgba_png(&rgba)?;
    check_png_size(png.len())?;

    Ok(ProcessedCapture {
        png,
        width: rgba.width(),
        height: rgba.height(),
        rgba,
    })
}

pub(crate) fn write_clipboard(rgba: &RgbaImage) -> bool {
    let image = arboard::ImageData {
        width: rgba.width() as usize,
        height: rgba.height() as usize,
        bytes: std::borrow::Cow::Owned(rgba.as_raw().clone()),
    };
    let result = arboard::Clipboard::new().and_then(|mut clipboard| clipboard.set_image(image));
    match result {
        Ok(()) => true,
        Err(error) => {
            eprintln!("preview_capture: 写入系统剪贴板失败：{error}");
            false
        }
    }
}

pub(crate) fn wait_for_snapshot(
    receiver: Receiver<Result<Vec<u8>, CaptureError>>,
    timeout: Duration,
) -> Result<Vec<u8>, CaptureError> {
    match receiver.recv_timeout(timeout) {
        Ok(Ok(bytes)) if !bytes.is_empty() => Ok(bytes),
        Ok(Ok(_)) => {
            eprintln!("preview_capture: 平台快照为空");
            Err(CaptureError::CaptureFailed)
        }
        Ok(Err(error)) => Err(error),
        Err(RecvTimeoutError::Timeout) => {
            eprintln!("preview_capture: 平台快照超时");
            Err(CaptureError::CaptureFailed)
        }
        Err(RecvTimeoutError::Disconnected) => {
            eprintln!("preview_capture: 平台快照回调通道断开");
            Err(CaptureError::CaptureFailed)
        }
    }
}

#[tauri::command]
pub async fn preview_capture(
    window: tauri::WebviewWindow,
    request: serde_json::Value,
) -> Result<CaptureResponse, String> {
    ensure_main_label(window.label()).map_err(|error| error.code().to_string())?;
    let request = decode_request(request).map_err(|error| error.code().to_string())?;

    let visible = window.is_visible().unwrap_or(false);
    let minimized = window.is_minimized().unwrap_or(false);
    ensure_window_available(visible, minimized).map_err(|error| error.code().to_string())?;

    let (tx, rx) = mpsc::channel();
    if let Err(error) = window.with_webview(move |platform_webview| {
        platform::capture_visible(&platform_webview, tx);
    }) {
        eprintln!("preview_capture: 派发平台快照失败：{error}");
        return Err(CaptureError::CaptureFailed.code().to_string());
    }

    let received =
        match tauri::async_runtime::spawn_blocking(move || wait_for_snapshot(rx, CAPTURE_TIMEOUT))
            .await
        {
            Ok(result) => result,
            Err(error) => {
                eprintln!("preview_capture: 等待快照的工作线程失败：{error}");
                return Err(CaptureError::CaptureFailed.code().to_string());
            }
        };
    let snapshot = received.map_err(|error| error.code().to_string())?;

    let processed =
        process_snapshot(&snapshot, &request).map_err(|error| error.code().to_string())?;
    let clipboard_copied = write_clipboard(&processed.rgba);
    let png_base64 = base64::engine::general_purpose::STANDARD.encode(&processed.png);

    Ok(CaptureResponse {
        png_base64,
        width: processed.width,
        height: processed.height,
        clipboard_copied,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn request(
        x: f64,
        y: f64,
        width: f64,
        height: f64,
        viewport_width: f64,
        viewport_height: f64,
    ) -> CaptureRequest {
        CaptureRequest {
            rect: CaptureRect {
                x,
                y,
                width,
                height,
            },
            viewport: CaptureViewport {
                width: viewport_width,
                height: viewport_height,
            },
        }
    }

    #[test]
    fn accepts_valid_request() {
        let req = request(10.0, 20.0, 100.0, 50.0, 1000.0, 800.0);
        assert_eq!(validate_request(&req), Ok(()));
        // 边界贴合 viewport 也合法。
        assert_eq!(
            validate_request(&request(900.0, 750.0, 100.0, 50.0, 1000.0, 800.0)),
            Ok(())
        );
    }

    #[test]
    fn rejects_non_finite_values() {
        let base = request(0.0, 0.0, 10.0, 10.0, 100.0, 100.0);
        let mutations: [fn(&mut CaptureRequest); 6] = [
            |r| r.rect.x = f64::NAN,
            |r| r.rect.y = f64::INFINITY,
            |r| r.rect.width = f64::NEG_INFINITY,
            |r| r.rect.height = f64::NAN,
            |r| r.viewport.width = f64::INFINITY,
            |r| r.viewport.height = f64::NAN,
        ];
        for mutate in mutations {
            let mut req = base;
            mutate(&mut req);
            assert_eq!(validate_request(&req), Err(CaptureError::InvalidRequest));
        }
    }

    #[test]
    fn rejects_invalid_viewport_and_dimensions() {
        let invalid = [
            request(0.0, 0.0, 10.0, 10.0, 0.0, 100.0),
            request(0.0, 0.0, 10.0, 10.0, 100.0, -1.0),
            request(-0.1, 0.0, 10.0, 10.0, 100.0, 100.0),
            request(0.0, -0.1, 10.0, 10.0, 100.0, 100.0),
            request(0.0, 0.0, 0.0, 10.0, 100.0, 100.0),
            request(0.0, 0.0, 10.0, 0.5, 100.0, 100.0),
            request(0.0, 0.0, -10.0, 10.0, 100.0, 100.0),
        ];
        for req in invalid {
            assert_eq!(validate_request(&req), Err(CaptureError::InvalidRequest));
        }
    }

    #[test]
    fn rejects_rect_outside_viewport() {
        assert_eq!(
            validate_request(&request(95.0, 0.0, 10.0, 10.0, 100.0, 100.0)),
            Err(CaptureError::InvalidRequest)
        );
        assert_eq!(
            validate_request(&request(0.0, 95.0, 10.0, 10.0, 100.0, 100.0)),
            Err(CaptureError::InvalidRequest)
        );
    }

    #[test]
    fn decodes_json_request_and_rejects_malformed_payloads() {
        let parsed = decode_request(json!({
            "rect": { "x": 10, "y": 20, "width": 30, "height": 40 },
            "viewport": { "width": 100, "height": 100 }
        }))
        .unwrap();
        assert_eq!(parsed, request(10.0, 20.0, 30.0, 40.0, 100.0, 100.0));

        assert_eq!(
            decode_request(json!({ "rect": { "x": 0, "y": 0, "width": 10 } })).unwrap_err(),
            CaptureError::InvalidRequest
        );
        assert_eq!(
            decode_request(json!({
                "rect": { "x": 0, "y": 0, "width": 10, "height": 10 },
                "viewport": { "width": 5, "height": 100 }
            }))
            .unwrap_err(),
            CaptureError::InvalidRequest
        );
    }

    #[test]
    fn error_codes_are_stable() {
        assert_eq!(CaptureError::InvalidRequest.code(), "invalid-request");
        assert_eq!(CaptureError::WindowUnavailable.code(), "window-unavailable");
        assert_eq!(
            CaptureError::PlatformUnsupported.code(),
            "platform-unsupported"
        );
        assert_eq!(CaptureError::CaptureFailed.code(), "capture-failed");
        assert_eq!(CaptureError::ImageTooLarge.code(), "image-too-large");
    }

    #[test]
    fn checks_main_label_and_window_state() {
        assert_eq!(ensure_main_label(crate::window::MAIN), Ok(()));
        assert_eq!(
            ensure_main_label("pi-star-window-0"),
            Err(CaptureError::InvalidRequest)
        );
        assert_eq!(
            ensure_main_label(crate::window::SPLASH),
            Err(CaptureError::InvalidRequest)
        );
        assert_eq!(ensure_window_available(true, false), Ok(()));
        assert_eq!(
            ensure_window_available(false, false),
            Err(CaptureError::WindowUnavailable)
        );
        assert_eq!(
            ensure_window_available(true, true),
            Err(CaptureError::WindowUnavailable)
        );
    }

    #[test]
    fn maps_scaled_rects_at_common_scale_factors() {
        let region = crop_geometry(
            1250,
            1250,
            &request(100.0, 80.0, 200.0, 160.0, 1000.0, 1000.0),
        )
        .unwrap();
        assert_eq!(
            region,
            CropRegion {
                x: 125,
                y: 100,
                width: 250,
                height: 200,
            }
        );

        let region =
            crop_geometry(1500, 900, &request(10.0, 20.0, 100.0, 50.0, 1000.0, 600.0)).unwrap();
        assert_eq!(
            region,
            CropRegion {
                x: 15,
                y: 30,
                width: 150,
                height: 75,
            }
        );

        let region =
            crop_geometry(2000, 1600, &request(10.2, 20.6, 100.4, 50.5, 1000.0, 800.0)).unwrap();
        assert_eq!(
            region,
            CropRegion {
                x: 20,
                y: 41,
                width: 201,
                height: 101,
            }
        );
    }

    #[test]
    fn maps_differs_and_rounds_half_pixels() {
        let region =
            crop_geometry(100, 100, &request(10.5, 20.5, 10.5, 5.5, 100.0, 100.0)).unwrap();
        assert_eq!(
            region,
            CropRegion {
                x: 11,
                y: 21,
                width: 11,
                height: 6,
            }
        );

        let full =
            crop_geometry(1250, 625, &request(0.0, 0.0, 1000.0, 500.0, 1000.0, 500.0)).unwrap();
        assert_eq!(
            full,
            CropRegion {
                x: 0,
                y: 0,
                width: 1250,
                height: 625,
            }
        );
    }

    #[test]
    fn clamps_crop_to_image_bounds_with_minimum_one_pixel() {
        let region = crop_geometry(100, 100, &request(95.0, 95.0, 5.0, 5.0, 100.0, 100.0)).unwrap();
        assert_eq!(
            region,
            CropRegion {
                x: 95,
                y: 95,
                width: 5,
                height: 5,
            }
        );

        // 低倍率快照下原点会舍入到图像边界，必须 clamp 回最后一个有效像素，
        // 同时宽高至少保留 1。
        let region = crop_geometry(10, 10, &request(99.0, 99.0, 1.0, 1.0, 100.0, 100.0)).unwrap();
        assert_eq!(
            region,
            CropRegion {
                x: 9,
                y: 9,
                width: 1,
                height: 1,
            }
        );
    }

    #[test]
    fn enforces_dimension_and_png_byte_limits() {
        assert_eq!(check_dimensions(8192, 8192), Ok(()));
        assert_eq!(check_dimensions(8193, 1), Err(CaptureError::ImageTooLarge));
        assert_eq!(check_dimensions(1, 8193), Err(CaptureError::ImageTooLarge));
        assert_eq!(check_png_size(MAX_PNG_BYTES), Ok(()));
        assert_eq!(
            check_png_size(MAX_PNG_BYTES + 1),
            Err(CaptureError::ImageTooLarge)
        );

        let oversized = crop_geometry(9000, 100, &request(0.0, 0.0, 9000.0, 100.0, 9000.0, 100.0));
        assert_eq!(oversized, Err(CaptureError::ImageTooLarge));
    }

    #[test]
    fn encodes_png_and_crops_pixel_data() {
        let mut source = RgbaImage::new(4, 4);
        for y in 0..4 {
            for x in 0..4 {
                source.put_pixel(x, y, image::Rgba([x as u8, y as u8, 7, 255]));
            }
        }
        let source_png = encode_rgba_png(&source).unwrap();
        assert!(source_png.starts_with(&[0x89, b'P', b'N', b'G']));

        let processed =
            process_snapshot(&source_png, &request(1.0, 1.0, 2.0, 2.0, 4.0, 4.0)).unwrap();
        assert_eq!(processed.width, 2);
        assert_eq!(processed.height, 2);
        assert!(processed.png.starts_with(&[0x89, b'P', b'N', b'G']));

        let decoded = image::load_from_memory(&processed.png).unwrap().to_rgba8();
        assert_eq!(decoded.dimensions(), (2, 2));
        for y in 0..2 {
            for x in 0..2 {
                assert_eq!(
                    *decoded.get_pixel(x, y),
                    image::Rgba([(x + 1) as u8, (y + 1) as u8, 7, 255])
                );
            }
        }
        assert_eq!(decoded.as_raw(), processed.rgba.as_raw());
    }

    #[test]
    fn decodes_tiff_snapshot_for_macos_postprocessing() {
        let source = RgbaImage::from_pixel(3, 2, image::Rgba([9, 8, 7, 255]));
        let mut cursor = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(source)
            .write_to(&mut cursor, image::ImageFormat::Tiff)
            .unwrap();
        let tiff = cursor.into_inner();

        let processed = process_snapshot(&tiff, &request(0.0, 0.0, 3.0, 2.0, 3.0, 2.0)).unwrap();
        assert_eq!((processed.width, processed.height), (3, 2));
        let decoded = image::load_from_memory(&processed.png).unwrap().to_rgba8();
        assert_eq!(*decoded.get_pixel(1, 1), image::Rgba([9, 8, 7, 255]));
    }

    #[test]
    fn rejects_undecodable_snapshot() {
        assert_eq!(
            process_snapshot(b"not an image", &request(0.0, 0.0, 1.0, 1.0, 10.0, 10.0)).err(),
            Some(CaptureError::CaptureFailed)
        );
    }

    #[test]
    fn waits_for_snapshot_with_platform_error_and_timeout_mapping() {
        let (tx, rx) = mpsc::channel();
        tx.send(Err(CaptureError::PlatformUnsupported)).unwrap();
        assert_eq!(
            wait_for_snapshot(rx, Duration::from_secs(1)),
            Err(CaptureError::PlatformUnsupported)
        );

        let (_tx, rx) = mpsc::channel();
        assert_eq!(
            wait_for_snapshot(rx, Duration::from_millis(10)),
            Err(CaptureError::CaptureFailed)
        );

        let (tx, rx) = mpsc::channel();
        drop(tx);
        assert_eq!(
            wait_for_snapshot(rx, Duration::from_millis(10)),
            Err(CaptureError::CaptureFailed)
        );
    }
}
