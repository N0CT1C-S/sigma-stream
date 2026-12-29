use axum::{
    body::Body,
    extract::{Path, Query, Request},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use tower_http::cors::CorsLayer;

#[derive(Serialize)]
struct HealthResponse {
    status: String,
    service: String,
}

#[derive(Deserialize)]
struct ProxyQuery {
    url: String,
}

fn public_dir() -> PathBuf {
    let local = PathBuf::from("../public");
    if local.exists() {
        local
    } else {
        PathBuf::from("public")
    }
}

async fn health() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok".to_string(),
        service: "sigma-stream-backend".to_string(),
    })
}

async fn get_catalog() -> impl IntoResponse {
    let path = public_dir().join("catalog.json");
    match fs::read_to_string(path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(data) => (StatusCode::OK, Json(data)).into_response(),
            Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "catalog.json rusak").into_response(),
        },
        Err(_) => (StatusCode::NOT_FOUND, "catalog.json tidak ditemukan").into_response(),
    }
}

async fn get_episodes(Path(id): Path<String>) -> impl IntoResponse {
    let safe_id: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let path = public_dir().join("episodes").join(format!("{}.json", safe_id));
    match fs::read_to_string(path) {
        Ok(raw) => match serde_json::from_str::<Value>(&raw) {
            Ok(data) => (StatusCode::OK, Json(data)).into_response(),
            Err(_) => (StatusCode::INTERNAL_SERVER_ERROR, "file episode rusak").into_response(),
        },
        Err(_) => (StatusCode::NOT_FOUND, "episode tidak ditemukan").into_response(),
    }
}

async fn list_titles() -> impl IntoResponse {
    match fs::read_to_string("../daftar-judul.txt") {
        Ok(content) => {
            let titles: Vec<String> = content
                .lines()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            (StatusCode::OK, Json(titles)).into_response()
        }
        Err(_) => (StatusCode::NOT_FOUND, Json(Vec::<String>::new())).into_response(),
    }
}

fn proxy_headers(req_headers: &HeaderMap) -> HeaderMap {
    let mut h = HeaderMap::new();
    if let Some(v) = req_headers.get(header::RANGE) {
        if let Ok(v) = HeaderValue::from_bytes(v.as_bytes()) {
            h.insert(header::RANGE, v);
        }
    }
    h.insert(
        header::USER_AGENT,
        HeaderValue::from_static(
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        ),
    );
    h.insert(
        header::ACCEPT,
        HeaderValue::from_static("*/*"),
    );
    h
}

/// Rewrite an HLS playlist so every segment/key/variant URL points back at our proxy.
fn rewrite_playlist(base_url: &str, body: &str) -> String {
    let base = match url::Url::parse(base_url) {
        Ok(u) => u,
        Err(_) => return body.to_string(),
    };
    body.split('\n')
        .map(|raw| {
            let line = raw.trim_end_matches('\r');
            if line.starts_with('#') {
                // #EXT-X-KEY:...URI="..."
                // #EXT-X-MAP:...URI="..."
                if let Some(idx) = line.find("URI=\"") {
                    let start = idx + 5;
                    if let Some(rel_end) = line[start..].find('"') {
                        let end = start + rel_end;
                        let uri = &line[start..end];
                        if !uri.starts_with("http") {
                            if let Ok(abs) = base.join(uri) {
                                let proxied = format!(
                                    "/api/proxy?url={}",
                                    urlencoding::encode(abs.as_str())
                                );
                                return format!("{}{}{}", &line[..start], proxied, &line[end..]);
                            }
                        }
                    }
                }
                return line.to_string();
            }
            if line.is_empty() {
                return line.to_string();
            }
            let resolved = match base.join(line) {
                Ok(u) => u,
                Err(_) => return line.to_string(),
            };
            format!("/api/proxy?url={}", urlencoding::encode(resolved.as_str()))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

async fn proxy_stream(Query(params): Query<ProxyQuery>, req: Request) -> impl IntoResponse {
    if !(params.url.starts_with("http://") || params.url.starts_with("https://")) {
        return (StatusCode::BAD_REQUEST, "url tidak valid").into_response();
    }
    let range = req
        .headers()
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .unwrap_or_default();

    let mut builder = client
        .get(&params.url)
        .headers(proxy_headers(req.headers()));

    if params.url.contains("mp4upload.com") {
        builder = builder.header(reqwest::header::REFERER, "https://www.mp4upload.com/");
    } else if params.url.contains("b-cdn.net") {
        builder = builder.header(reqwest::header::REFERER, "https://iframe.mediadelivery.net/");
    }

    if let Some(r) = &range {
        if let Ok(v) = reqwest::header::HeaderValue::from_str(r) {
            builder = builder.header(reqwest::header::RANGE, v);
        }
    }

    let resp = match builder.send().await {
        Ok(r) => r,
        Err(e) => { eprintln!("proxy err: {e:?}"); return StatusCode::BAD_GATEWAY.into_response(); },
    };

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();

    if !status.is_success() {
        let body = resp.bytes().await.unwrap_or_default();
        return Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, content_type)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"))
            .body(Body::from(body))
            .unwrap_or_else(|_| StatusCode::BAD_GATEWAY.into_response());
    }

    let is_playlist = content_type.contains("mpegurl")
        || content_type.contains("m3u8")
        || params.url.contains(".m3u8");

    if is_playlist {
        match resp.text().await {
            Ok(text) => {
                let rewritten = rewrite_playlist(&params.url, &text);
                Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
                    .header(header::CACHE_CONTROL, "no-cache")
                    .header(
                        header::ACCESS_CONTROL_ALLOW_ORIGIN,
                        HeaderValue::from_static("*"),
                    )
                    .body(Body::from(rewritten))
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
            }
            Err(_) => StatusCode::BAD_GATEWAY.into_response(),
        }
    } else {
        let mut headers = HeaderMap::new();
        if params.url.contains(".mp4") {
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("video/mp4"));
        } else if let Some(v) = resp.headers().get(reqwest::header::CONTENT_TYPE) {
            if let Ok(v) = HeaderValue::from_bytes(v.as_bytes()) {
                headers.insert(header::CONTENT_TYPE, v);
            }
        }
        if let Some(v) = resp.headers().get(reqwest::header::CONTENT_LENGTH) {
            if let Ok(v) = HeaderValue::from_bytes(v.as_bytes()) {
                headers.insert(header::CONTENT_LENGTH, v);
            }
        }
        if let Some(v) = resp.headers().get(reqwest::header::CONTENT_RANGE) {
            if let Ok(v) = HeaderValue::from_bytes(v.as_bytes()) {
                headers.insert(header::CONTENT_RANGE, v);
            }
        }
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_static("*"),
        );
        headers.insert(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            HeaderValue::from_static("Content-Length, Content-Range, Accept-Ranges"),
        );
        headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));

        (status, headers, Body::from_stream(resp.bytes_stream())).into_response()
    }
}

#[derive(serde::Deserialize)]
struct ExtractQuery {
    url: String,
}

async fn extract_stream(Query(params): Query<ExtractQuery>) -> impl IntoResponse {
    let raw = params.url.trim();
    if !raw.contains("mp4upload.com") {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "host belum didukung" })),
        );
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .unwrap_or_default();

    let is_direct_mp4 = raw.contains(".mp4") && raw.contains("/d/");
    if is_direct_mp4 {
        let probe = client
            .get(raw)
            .header(
                reqwest::header::USER_AGENT,
                "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
            )
            .header(reqwest::header::REFERER, "https://www.mp4upload.com/")
            .header(reqwest::header::RANGE, "bytes=0-0")
            .send()
            .await;

        return match probe {
            Ok(r) if r.status().is_success() => {
                let proxy_url = format!("/api/proxy?url={}", urlencoding::encode(raw));
                (
                    StatusCode::OK,
                    Json(serde_json::json!({ "url": raw, "proxyUrl": proxy_url })),
                )
            }
            Ok(r) => (
                StatusCode::from_u16(r.status().as_u16()).unwrap_or(StatusCode::NOT_FOUND),
                Json(serde_json::json!({ "error": "link mp4 sudah expired" })),
            ),
            Err(_) => (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": "gagal memeriksa link mp4" })),
            ),
        };
    }

    let id = regex::Regex::new(r"mp4upload\.com/(?:embed-)?([a-zA-Z0-9]+)(?:\.html?)?(?:[?#].*)?$")
        .ok()
        .and_then(|re| re.captures(raw))
        .and_then(|c| c.get(1).map(|m| m.as_str().to_string()))
        .unwrap_or_default();

    if id.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "id mp4upload tidak valid" })),
        );
    }

    let embed_url = format!("https://www.mp4upload.com/embed-{}.html", id);
    let resp = match client
        .get(&embed_url)
        .header(
            reqwest::header::USER_AGENT,
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
        )
        .header(reqwest::header::REFERER, "https://www.mp4upload.com/")
        .send()
        .await
    {
        Ok(r) => r,
        Err(_) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": "gagal fetch halaman" })),
            );
        }
    };

    if !resp.status().is_success() {
        let code = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::NOT_FOUND);
        return (
            code,
            Json(serde_json::json!({ "error": "halaman embed tidak tersedia" })),
        );
    }

    let html = resp.text().await.unwrap_or_default();
    let patterns = [
        r#"(?:<video[^>]+src=|src:\s*)["'](https?://[^"']+\.mp4[^"']*)["']"#,
        r#"<source[^>]+src=["'](https?://[^"']+\.mp4[^"']*)["']"#,
    ];

    for pattern in patterns {
        if let Ok(re) = regex::Regex::new(pattern) {
            if let Some(cap) = re.captures(&html) {
                let direct = cap[1].to_string();
                let proxy_url = format!("/api/proxy?url={}", urlencoding::encode(&direct));
                return (
                    StatusCode::OK,
                    Json(serde_json::json!({ "url": direct, "proxyUrl": proxy_url })),
                );
            }
        }
    }

    (
        StatusCode::NOT_FOUND,
        Json(serde_json::json!({ "error": "link mp4 tidak ketemu" })),
    )
}

#[tokio::main]
async fn main() {
    let app = Router::new()
        .route("/api/health", get(health))
        .route("/api/catalog", get(get_catalog))
        .route("/api/episodes/{id}", get(get_episodes))
        .route("/api/titles", get(list_titles))
        .route("/api/proxy", get(proxy_stream))
        .route("/api/extract", get(extract_stream))
        .layer(CorsLayer::permissive());

    let listener = tokio::net::TcpListener::bind("0.0.0.0:5060").await.unwrap();
    println!("sigma-stream-backend jalan di http://0.0.0.0:5060");
    axum::serve(listener, app).await.unwrap();
}