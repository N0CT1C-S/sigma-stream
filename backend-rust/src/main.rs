use axum::{
    extract::Query,
    http::{header, StatusCode},
    response::IntoResponse,
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::fs;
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

async fn health() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok".to_string(),
        service: "sigma-stream-backend".to_string(),
    })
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

async fn proxy_stream(Query(params): Query<ProxyQuery>) -> impl IntoResponse {
    let client = reqwest::Client::new();
    match client.get(&params.url).send().await {
        Ok(resp) => {
            let content_type = resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("application/octet-stream")
                .to_string();
            match resp.bytes().await {
                Ok(bytes) => ([(header::CONTENT_TYPE, content_type)], bytes).into_response(),
                Err(_) => (StatusCode::BAD_GATEWAY, "gagal baca stream").into_response(),
            }
        }
        Err(_) => (StatusCode::BAD_GATEWAY, "gagal konek ke sumber").into_response(),
    }
}

#[tokio::main]
async fn main() {
    let app = Router::new()
        .route("/api/health", get(health))
        .route("/api/titles", get(list_titles))
        .route("/api/proxy", get(proxy_stream))
        .layer(CorsLayer::permissive());

    let listener = tokio::net::TcpListener::bind("0.0.0.0:5060").await.unwrap();
    println!("sigma-stream-backend jalan di http://0.0.0.0:5060");
    axum::serve(listener, app).await.unwrap();
}
