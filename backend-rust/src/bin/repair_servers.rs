use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, REFERER, USER_AGENT};
use reqwest::Client;
use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::env;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::fs;
use tokio::sync::{Mutex, Semaphore};

const DEAD_HOSTS: &[&str] = &[
    "turbovidhls.com",
    "turbovid",
    "desustream",
    "desudrive",
    "odstream",
    "safelinku",
    "ouo.io",
    "bit.ly",
    "tinyurl",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Server {
    #[serde(rename = "serverName")]
    server_name: String,
    quality: String,
    url: String,
    #[serde(rename = "embedUrl")]
    embed_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Episode {
    number: f64,
    title: String,
    duration: String,
    synopsis: String,
    thumbnail: String,
    url: String,
    #[serde(rename = "embedUrl")]
    embed_url: String,
    servers: Vec<Server>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct EpisodeFile {
    id: String,
    title: String,
    total: usize,
    episodes: Vec<Episode>,
}

fn is_dead(url: &str) -> bool {
    let lower = url.to_lowercase();
    DEAD_HOSTS.iter().any(|h| lower.contains(h))
}

fn build_client() -> Client {
    let mut headers = HeaderMap::new();
    headers.insert(
        USER_AGENT,
        HeaderValue::from_static(
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
        ),
    );
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"),
    );
    Client::builder()
        .default_headers(headers)
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap()
}

async fn fetch_html(client: &Client, url: &str, referer: &str) -> Option<String> {
    let mut req = client.get(url);
    if !referer.is_empty() {
        req = req.header(REFERER, referer);
    }
    req.send().await.ok()?.error_for_status().ok()?.text().await.ok()
}

fn normalize_title(s: &str) -> String {
    let mut t = s.to_lowercase();
    let re_strip = Regex::new(r"subtitle indonesia|sub indo|\(tv\)|\[.*?\]|\(.*?\)").unwrap();
    t = re_strip.replace_all(&t, "").to_string();
    let re_s2 = Regex::new(r"\b2nd season\b|\bseason 2\b|\bs2\b|\bii\b").unwrap();
    t = re_s2.replace_all(&t, "s2").to_string();
    let re_s3 = Regex::new(r"\b3rd season\b|\bseason 3\b|\bs3\b|\biii\b").unwrap();
    t = re_s3.replace_all(&t, "s3").to_string();
    let re_s4 = Regex::new(r"\b4th season\b|\bseason 4\b|\bs4\b|\biv\b").unwrap();
    t = re_s4.replace_all(&t, "s4").to_string();
    let re_non = Regex::new(r"[^a-z0-9]+").unwrap();
    re_non.replace_all(&t, " ").trim().to_string()
}

fn title_similarity(a: &str, b: &str) -> f64 {
    let wa: HashSet<String> = normalize_title(a)
        .split_whitespace()
        .filter(|w| w.len() > 1)
        .map(|s| s.to_string())
        .collect();
    let wb: HashSet<String> = normalize_title(b)
        .split_whitespace()
        .filter(|w| w.len() > 1)
        .map(|s| s.to_string())
        .collect();
    if wa.is_empty() || wb.is_empty() {
        return 0.0;
    }
    let overlap = wa.intersection(&wb).count() as f64;
    overlap / (wa.len().max(wb.len()) as f64)
}

fn clean_query(title: &str) -> String {
    let re1 = Regex::new(r"(?i)Subtitle Indonesia|Sub Indo").unwrap();
    let re2 = Regex::new(r"[:–—].*$").unwrap();
    let re3 = Regex::new(r"(?i)\b(\d+(st|nd|rd|th)\s*Season|Season\s*\d+|Part\s*\d+|S\d+)\b").unwrap();
    let re4 = Regex::new(r"[^\w\s-]").unwrap();
    let s1 = re1.replace_all(title, "");
    let s2 = re2.replace_all(&s1, "");
    let s3 = re3.replace_all(&s2, "");
    let s4 = re4.replace_all(&s3, " ");
    s4.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn encode_query(input: &str) -> String {
    let mut out = String::new();
    for b in input.bytes() {
        match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn to_embed_url(raw: &str) -> String {
    let u = raw.trim();
    if u.is_empty() || !u.starts_with("http") || is_dead(u) {
        return String::new();
    }
    let re_gd = Regex::new(r"drive\.google\.com/(?:file/d/|open\?id=)([a-zA-Z0-9_-]+)").unwrap();
    if let Some(cap) = re_gd.captures(u) {
        return format!("https://drive.google.com/file/d/{}/preview", &cap[1]);
    }
    let re_mega = Regex::new(r"(?i)mega\.nz/file/").unwrap();
    if re_mega.is_match(u) {
        return u.replace("/file/", "/embed/");
    }
    u.to_string()
}

async fn scrape_nontonanime(client: &Client, title: &str) -> HashMap<i64, Vec<Server>> {
    let mut out = HashMap::new();
    let q = encode_query(&clean_query(title));
    let Some(s_html) = fetch_html(client, &format!("https://nontonanime.id/?s={}", q), "https://nontonanime.id/").await else {
        return out;
    };
    let best_url = {
        let doc = Html::parse_document(&s_html);
        let sel = Selector::parse("a[href*=\"/anime/\"]").unwrap();
        let mut best = String::new();
        let mut best_score = 0.0;
        for el in doc.select(&sel) {
            let href = el.value().attr("href").unwrap_or("");
            let cand = el.value().attr("title").map(|s| s.to_string()).unwrap_or_else(|| el.text().collect::<String>().trim().to_string());
            if href.is_empty() || cand.is_empty() {
                continue;
            }
            let score = title_similarity(title, &cand);
            if score > best_score && score >= 0.55 {
                best_score = score;
                best = href.to_string();
            }
        }
        best
    };
    if best_url.is_empty() {
        return out;
    }
    let Some(d_html) = fetch_html(client, &best_url, "https://nontonanime.id/").await else {
        return out;
    };
    let ep_urls = {
        let doc = Html::parse_document(&d_html);
        let sel = Selector::parse("a[href]").unwrap();
        let re_ep = Regex::new(r"(?i)episode-(\d+)").unwrap();
        let re_num = Regex::new(r"(\d+)").unwrap();
        let mut list = Vec::new();
        let mut seen = HashSet::new();
        for el in doc.select(&sel) {
            let href = el.value().attr("href").unwrap_or("").to_string();
            let txt = el.text().collect::<String>();
            if re_ep.is_match(&href) && seen.insert(href.clone()) {
                let m = re_ep.captures(&href).or_else(|| re_num.captures(&txt));
                if let Some(cap) = m {
                    if let Ok(n) = cap[1].parse::<i64>() {
                        list.push((n, href));
                    }
                }
            }
        }
        list
    };
    for (num, url) in ep_urls {
        if let Some(e_html) = fetch_html(client, &url, &best_url).await {
            let doc = Html::parse_document(&e_html);
            let sel = Selector::parse("iframe[src], [data-src]").unwrap();
            let mut srvs: Vec<Server> = Vec::new();
            for (i, el) in doc.select(&sel).enumerate() {
                let raw = el.value().attr("src").or_else(|| el.value().attr("data-src")).unwrap_or("");
                let src = to_embed_url(raw);
                if !src.is_empty() && !srvs.iter().any(|s| s.embed_url == src) {
                    srvs.push(Server {
                        server_name: format!("[NontonAnimeID] Server {} 720p", i + 1),
                        quality: "720p HD".to_string(),
                        url: src.clone(),
                        embed_url: src,
                    });
                }
            }
            if !srvs.is_empty() {
                out.insert(num, srvs);
            }
        }
    }
    out
}

async fn scrape_kuronime(client: &Client, title: &str) -> HashMap<i64, Vec<Server>> {
    let mut out = HashMap::new();
    let q = encode_query(&clean_query(title));
    let Some(s_html) = fetch_html(client, &format!("https://kuronime.sbs/?s={}", q), "https://kuronime.sbs/").await else {
        return out;
    };
    let best_url = {
        let doc = Html::parse_document(&s_html);
        let sel = Selector::parse("article a[href], .bsx a[href]").unwrap();
        let mut best = String::new();
        let mut best_score = 0.0;
        for el in doc.select(&sel) {
            let href = el.value().attr("href").unwrap_or("");
            let cand = el.value().attr("title").map(|s| s.to_string()).unwrap_or_else(|| el.text().collect::<String>().trim().to_string());
            if !href.contains("kuronime.sbs/anime/") || cand.is_empty() {
                continue;
            }
            let score = title_similarity(title, &cand);
            if score > best_score && score >= 0.55 {
                best_score = score;
                best = href.to_string();
            }
        }
        best
    };
    if best_url.is_empty() {
        return out;
    }
    let Some(d_html) = fetch_html(client, &best_url, "https://kuronime.sbs/").await else {
        return out;
    };
    let ep_urls = {
        let doc = Html::parse_document(&d_html);
        let sel = Selector::parse(".eplister a[href], a[href*=\"episode\"]").unwrap();
        let re_ep = Regex::new(r"(?i)episode-(\d+)").unwrap();
        let mut list = Vec::new();
        let mut seen = HashSet::new();
        for el in doc.select(&sel) {
            let href = el.value().attr("href").unwrap_or("").to_string();
            if let Some(cap) = re_ep.captures(&href) {
                if seen.insert(href.clone()) {
                    if let Ok(n) = cap[1].parse::<i64>() {
                        list.push((n, href));
                    }
                }
            }
        }
        list
    };
    for (num, url) in ep_urls {
        if let Some(e_html) = fetch_html(client, &url, &best_url).await {
            let doc = Html::parse_document(&e_html);
            let sel = Selector::parse("#embed_holder iframe[src], .player-embed iframe[src], select.mirror option[value]").unwrap();
            let mut srvs: Vec<Server> = Vec::new();
            for (i, el) in doc.select(&sel).enumerate() {
                let mut raw = el.value().attr("src").unwrap_or("").to_string();
                let val = el.value().attr("value").unwrap_or("");
                if raw.is_empty() && !val.is_empty() {
                    if let Ok(bytes) = B64.decode(val.as_bytes()) {
                        let frag = String::from_utf8_lossy(&bytes);
                        let d = Html::parse_fragment(&frag);
                        let isel = Selector::parse("iframe").unwrap();
                        if let Some(ifr) = d.select(&isel).next() {
                            raw = ifr.value().attr("src").unwrap_or("").to_string();
                        }
                    }
                }
                let src = to_embed_url(&raw);
                if !src.is_empty() && !srvs.iter().any(|s| s.embed_url == src) {
                    srvs.push(Server {
                        server_name: format!("[Kuronime] Mirror {} 720p", i + 1),
                        quality: "720p HD".to_string(),
                        url: src.clone(),
                        embed_url: src,
                    });
                }
            }
            if !srvs.is_empty() {
                out.insert(num, srvs);
            }
        }
    }
    out
}

async fn scrape_sameha(client: &Client, title: &str) -> HashMap<i64, Vec<Server>> {
    let mut out = HashMap::new();
    let q = encode_query(&clean_query(title));
    let Some(s_html) = fetch_html(client, &format!("https://samehadaku.li/?s={}", q), "https://samehadaku.li/").await else {
        return out;
    };
    let best_url = {
        let doc = Html::parse_document(&s_html);
        let sel = Selector::parse("a[href*=\"/anime/\"]").unwrap();
        let re_anime = Regex::new(r"/anime/[^/?#]+/?$").unwrap();
        let mut best = String::new();
        let mut best_score = 0.0;
        for el in doc.select(&sel) {
            let href = el.value().attr("href").unwrap_or("");
            let cand = el.value().attr("title").map(|s| s.to_string()).unwrap_or_else(|| el.text().collect::<String>().trim().to_string());
            if !re_anime.is_match(href) || cand.is_empty() {
                continue;
            }
            let score = title_similarity(title, &cand);
            if score > best_score && score >= 0.55 {
                best_score = score;
                best = href.to_string();
            }
        }
        best
    };
    if best_url.is_empty() {
        return out;
    }
    let Some(d_html) = fetch_html(client, &best_url, "https://samehadaku.li/").await else {
        return out;
    };
    let ep_urls = {
        let doc = Html::parse_document(&d_html);
        let sel = Selector::parse(".lstepsiode ul li a[href], .eplister ul li a[href], .epsleft a[href]").unwrap();
        let re_ep = Regex::new(r"(?i)-episode-(\d+)").unwrap();
        let mut list = Vec::new();
        let mut seen = HashSet::new();
        for el in doc.select(&sel) {
            let href = el.value().attr("href").unwrap_or("").to_string();
            if let Some(cap) = re_ep.captures(&href) {
                if seen.insert(href.clone()) {
                    if let Ok(n) = cap[1].parse::<i64>() {
                        list.push((n, href));
                    }
                }
            }
        }
        list
    };
    let re_host = Regex::new(r"(?i)drive\.google|mega\.nz|pixeldrain|acefile|mp4upload").unwrap();
    for (num, url) in ep_urls {
        if let Some(e_html) = fetch_html(client, &url, &best_url).await {
            let doc = Html::parse_document(&e_html);
            let mut srvs: Vec<Server> = Vec::new();
            let ifr_sel = Selector::parse("#player_embed iframe, .player-embed iframe").unwrap();
            if let Some(ifr) = doc.select(&ifr_sel).next() {
                let src = to_embed_url(ifr.value().attr("src").unwrap_or(""));
                if !src.is_empty() {
                    srvs.push(Server {
                        server_name: "[Samehadaku] Server 1 720p".to_string(),
                        quality: "720p HD".to_string(),
                        url: src.clone(),
                        embed_url: src,
                    });
                }
            }
            let dl_sel = Selector::parse(".download-eps a[href]").unwrap();
            for a in doc.select(&dl_sel) {
                let href = to_embed_url(a.value().attr("href").unwrap_or(""));
                let host = a.text().collect::<String>().trim().to_string();
                let label = if host.is_empty() { "Mirror" } else { &host };
                if !href.is_empty() && re_host.is_match(&href) && !srvs.iter().any(|s| s.embed_url == href) {
                    srvs.insert(
                        0,
                        Server {
                            server_name: format!("[Samehadaku] {} 720p", label),
                            quality: "720p HD".to_string(),
                            url: href.clone(),
                            embed_url: href,
                        },
                    );
                }
            }
            if !srvs.is_empty() {
                out.insert(num, srvs);
            }
        }
    }
    out
}

#[tokio::main]
async fn main() {
    let dir_arg = env::args()
        .find(|a| a.starts_with("--dir="))
        .map(|a| a.trim_start_matches("--dir=").to_string())
        .unwrap_or_else(|| "../public".to_string());
    let web_root = PathBuf::from(&dir_arg);
    let catalog_path = web_root.join("catalog.json");
    let episodes_dir = web_root.join("episodes");

    let raw = fs::read_to_string(&catalog_path).await.expect("gagal baca catalog.json");
    let catalog: Vec<Value> = serde_json::from_str(&raw).expect("catalog.json tidak valid");

    let client = build_client();
    let sem = Arc::new(Semaphore::new(4));
    let fixed_titles = Arc::new(Mutex::new(0usize));
    let fixed_eps = Arc::new(Mutex::new(0usize));
    let mut handles = Vec::new();

    for item in catalog {
        let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if id.is_empty() || title.is_empty() {
            continue;
        }
        let fp = episodes_dir.join(format!("{}.json", id));
        let client = client.clone();
        let sem = sem.clone();
        let fixed_titles = fixed_titles.clone();
        let fixed_eps = fixed_eps.clone();

        handles.push(tokio::spawn(async move {
            let Ok(ep_raw) = fs::read_to_string(&fp).await else { return };
            let Ok(mut ep_data) = serde_json::from_str::<EpisodeFile>(&ep_raw) else { return };

            let mut cleaned_any = false;
            for ep in &mut ep_data.episodes {
                let before = ep.servers.len();
                ep.servers.retain(|s| !s.embed_url.is_empty() && !is_dead(&s.embed_url));
                if ep.servers.len() != before {
                    cleaned_any = true;
                    if let Some(first) = ep.servers.first() {
                        ep.url = first.embed_url.clone();
                        ep.embed_url = first.embed_url.clone();
                    } else {
                        ep.url.clear();
                        ep.embed_url.clear();
                    }
                }
            }

            let needed: HashSet<i64> = ep_data
                .episodes
                .iter()
                .filter(|e| e.servers.is_empty())
                .map(|e| e.number as i64)
                .collect();

            if needed.is_empty() {
                if cleaned_any {
                    if let Ok(json_str) = serde_json::to_string_pretty(&ep_data) {
                        let _ = fs::write(&fp, json_str).await;
                    }
                }
                return;
            }

            let _permit = sem.acquire().await.unwrap();
            println!("[REPAIR] {} ({}/{} ep kosong/mati)...", title, needed.len(), ep_data.episodes.len());

            let mut found: HashMap<i64, Vec<Server>> = HashMap::new();
            for name in ["NontonAnimeID", "Kuronime", "Samehadaku"] {
                if found.len() >= needed.len() {
                    break;
                }
                let res = match name {
                    "NontonAnimeID" => scrape_nontonanime(&client, &title).await,
                    "Kuronime" => scrape_kuronime(&client, &title).await,
                    _ => scrape_sameha(&client, &title).await,
                };
                if !res.is_empty() {
                    println!("  -> {}: ditemukan {} episode", name, res.len());
                }
                for (num, srvs) in res {
                    if needed.contains(&num) && !found.contains_key(&num) {
                        found.insert(num, srvs);
                    }
                }
            }

            let mut added = 0usize;
            for ep in &mut ep_data.episodes {
                if ep.servers.is_empty() {
                    if let Some(srvs) = found.get(&(ep.number as i64)) {
                        if !srvs.is_empty() {
                            ep.url = srvs[0].embed_url.clone();
                            ep.embed_url = srvs[0].embed_url.clone();
                            ep.servers = srvs.clone();
                            added += 1;
                        }
                    }
                }
            }

            if added > 0 || cleaned_any {
                if let Ok(json_str) = serde_json::to_string_pretty(&ep_data) {
                    let _ = fs::write(&fp, json_str).await;
                }
                if added > 0 {
                    *fixed_titles.lock().await += 1;
                    *fixed_eps.lock().await += added;
                    println!("  => TERISI {} episode baru!", added);
                }
            } else {
                println!("  => Belum tersedia mirror aktif.");
            }
        }));
    }

    for h in handles {
        let _ = h.await;
    }

    println!(
        "\nSELESAI! {} episode dari {} judul berhasil dipulihkan.",
        *fixed_eps.lock().await,
        *fixed_titles.lock().await
    );
}
