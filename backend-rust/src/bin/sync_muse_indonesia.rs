use regex::Regex;
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::env;
use std::path::PathBuf;
use tokio::fs;

const MUSE_CHANNEL_ID: &str = "UCxxnxya_32jcKj4yN1_kD7A";

struct Playlist {
    id: String,
    title: String,
}

struct VideoItem {
    number: f64,
    video_id: String,
    embed_url: String,
    watch_url: String,
}

fn normalize_title(s: &str) -> String {
    let lower = s.to_lowercase();
    let re_strip = Regex::new(r"\[.*?\]|\(.*?\)|subtitle indonesia|sub indo|muse indonesia").unwrap();
    let s1 = re_strip.replace_all(&lower, "");
    let re_non = Regex::new(r"[^a-z0-9]+").unwrap();
    re_non.replace_all(&s1, " ").trim().to_string()
}

fn is_match(catalog_title: &str, playlist_title: &str) -> bool {
    let a = normalize_title(catalog_title);
    let b = normalize_title(playlist_title);
    if a.is_empty() || b.is_empty() {
        return false;
    }
    b.contains(&a) || a.contains(&b)
}

async fn fetch_all_playlists(client: &Client, api_key: &str) -> Result<Vec<Playlist>, String> {
    let mut playlists = Vec::new();
    let mut page_token = String::new();

    loop {
        let mut params = vec![
            ("part", "snippet,contentDetails"),
            ("channelId", MUSE_CHANNEL_ID),
            ("maxResults", "50"),
            ("key", api_key),
        ];
        if !page_token.is_empty() {
            params.push(("pageToken", page_token.as_str()));
        }

        let resp = client
            .get("https://www.googleapis.com/youtube/v3/playlists")
            .query(&params)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("YouTube API Error: {} {}", status, text));
        }

        let data: Value = resp.json().await.map_err(|e| e.to_string())?;
        if let Some(items) = data.get("items").and_then(|v| v.as_array()) {
            for item in items {
                let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let title = item
                    .get("snippet")
                    .and_then(|s| s.get("title"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if !id.is_empty() {
                    playlists.push(Playlist { id, title });
                }
            }
        }

        page_token = data
            .get("nextPageToken")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if page_token.is_empty() {
            break;
        }
    }

    Ok(playlists)
}

async fn fetch_playlist_videos(client: &Client, api_key: &str, playlist_id: &str) -> Vec<VideoItem> {
    let mut videos = Vec::new();
    let mut page_token = String::new();
    let re_skip = Regex::new(r"(?i)private video|deleted video").unwrap();
    let re_ep1 = Regex::new(r"(?i)episode\s*0*(\d+(?:\.\d+)?)").unwrap();
    let re_ep2 = Regex::new(r"(?i)\bep\s*0*(\d+)").unwrap();

    loop {
        let mut params = vec![
            ("part", "snippet"),
            ("playlistId", playlist_id),
            ("maxResults", "50"),
            ("key", api_key),
        ];
        if !page_token.is_empty() {
            params.push(("pageToken", page_token.as_str()));
        }

        let Ok(resp) = client
            .get("https://www.googleapis.com/youtube/v3/playlistItems")
            .query(&params)
            .send()
            .await
        else {
            break;
        };
        if !resp.status().is_success() {
            break;
        }
        let Ok(data) = resp.json::<Value>().await else {
            break;
        };

        if let Some(items) = data.get("items").and_then(|v| v.as_array()) {
            for item in items {
                let Some(sn) = item.get("snippet") else { continue };
                let video_id = sn
                    .get("resourceId")
                    .and_then(|r| r.get("videoId"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let vid_title = sn.get("title").and_then(|v| v.as_str()).unwrap_or("");
                if video_id.is_empty() || re_skip.is_match(vid_title) {
                    continue;
                }

                let ep_num = re_ep1
                    .captures(vid_title)
                    .or_else(|| re_ep2.captures(vid_title))
                    .and_then(|c| c.get(1))
                    .and_then(|m| m.as_str().parse::<f64>().ok())
                    .unwrap_or_else(|| {
                        let pos = sn.get("position").and_then(|p| p.as_f64()).unwrap_or(videos.len() as f64);
                        pos + 1.0
                    });

                videos.push(VideoItem {
                    number: ep_num,
                    embed_url: format!("https://www.youtube-nocookie.com/embed/{}?rel=0", video_id),
                    watch_url: format!("https://www.youtube.com/watch?v={}", video_id),
                    video_id,
                });
            }
        }

        page_token = data
            .get("nextPageToken")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if page_token.is_empty() {
            break;
        }
    }

    videos.sort_by(|a, b| a.number.partial_cmp(&b.number).unwrap());
    videos
}

#[tokio::main]
async fn main() {
    let api_key = env::var("YT_API_KEY").unwrap_or_default();
    if api_key.is_empty() || api_key == "ISI_API_KEY_YOUTUBE_KAMU" {
        eprintln!("Set environment variable YT_API_KEY terlebih dahulu!");
        std::process::exit(1);
    }

    let dir_arg = env::args()
        .find(|a| a.starts_with("--dir="))
        .map(|a| a.trim_start_matches("--dir=").to_string())
        .unwrap_or_else(|| "../public".to_string());
    let web_root = PathBuf::from(&dir_arg);
    let catalog_path = web_root.join("catalog.json");
    let episodes_dir = web_root.join("episodes");

    let client = Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .unwrap();

    println!("Mengambil daftar playlist resmi Muse Indonesia...");
    let playlists = match fetch_all_playlists(&client, &api_key).await {
        Ok(list) => list,
        Err(err) => {
            eprintln!("{}", err);
            std::process::exit(1);
        }
    };
    println!("Total playlist ditemukan di Muse Indonesia: {}", playlists.len());

    let raw = fs::read_to_string(&catalog_path)
        .await
        .expect("gagal baca catalog.json");
    let catalog: Vec<Value> = serde_json::from_str(&raw).expect("catalog.json tidak valid");
    let mut matched_titles = 0usize;

    for anime in catalog {
        let id = anime.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let title = anime.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if id.is_empty() || title.is_empty() {
            continue;
        }

        let Some(matched_pl) = playlists.iter().find(|pl| is_match(&title, &pl.title)) else {
            continue;
        };

        let videos = fetch_playlist_videos(&client, &api_key, &matched_pl.id).await;
        if videos.is_empty() {
            continue;
        }

        let ep_path = episodes_dir.join(format!("{}.json", id));
        let mut ep_data: Value = match fs::read_to_string(&ep_path).await {
            Ok(s) => serde_json::from_str(&s).unwrap_or_else(|_| json!({ "id": id, "title": title, "episodes": [] })),
            Err(_) => json!({ "id": id, "title": title, "episodes": [] }),
        };

        let mut ep_map: BTreeMap<i64, Value> = BTreeMap::new();
        if let Some(arr) = ep_data.get("episodes").and_then(|v| v.as_array()) {
            for ep in arr {
                let num = ep.get("number").and_then(|v| v.as_f64()).unwrap_or(0.0);
                ep_map.insert((num * 10.0) as i64, ep.clone());
            }
        }

        for v in &videos {
            let key = (v.number * 10.0) as i64;
            let mut existing = ep_map.remove(&key).unwrap_or_else(|| {
                json!({
                    "number": v.number,
                    "title": format!("Episode {}", v.number),
                    "servers": []
                })
            });

            let muse_server = json!({
                "serverName": "Muse Indonesia (YouTube Resmi 1080p)",
                "quality": "1080p FHD",
                "url": v.watch_url,
                "embedUrl": v.embed_url,
                "isOfficial": true
            });

            let mut servers = vec![muse_server];
            if let Some(old_srvs) = existing.get("servers").and_then(|s| s.as_array()) {
                for s in old_srvs {
                    let embed = s.get("embedUrl").and_then(|u| u.as_str()).unwrap_or("");
                    if !embed.contains(&v.video_id) {
                        servers.push(s.clone());
                    }
                }
            }

            if let Some(obj) = existing.as_object_mut() {
                obj.insert("servers".to_string(), Value::Array(servers));
                obj.insert("url".to_string(), json!(v.embed_url));
                obj.insert("embedUrl".to_string(), json!(v.embed_url));
            }
            ep_map.insert(key, existing);
        }

        let sorted_eps: Vec<Value> = ep_map.into_values().collect();
        if let Some(obj) = ep_data.as_object_mut() {
            obj.insert("episodes".to_string(), Value::Array(sorted_eps));
        }

        if let Ok(json_str) = serde_json::to_string_pretty(&ep_data) {
            let _ = fs::write(&ep_path, json_str).await;
        }
        matched_titles += 1;
        println!(
            "[MUSE ID] {} -> Terhubung dengan \"{}\" ({} ep)",
            title,
            matched_pl.title,
            videos.len()
        );
    }

    println!(
        "\nSelesai! {} judul katalog berhasil terhubung ke Muse Indonesia.",
        matched_titles
    );
}
