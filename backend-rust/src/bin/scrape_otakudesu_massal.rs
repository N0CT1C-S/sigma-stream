use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, LOCATION, REFERER, USER_AGENT};
use reqwest::redirect::Policy;
use reqwest::{Client, Url};
use scraper::{Html, Selector};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::env;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::fs;
use tokio::sync::{Mutex, Semaphore};

const CANDIDATE_ORIGINS: &[&str] = &[
    "https://otakudesu.show",
    "https://otakudesu.or.at",
    "https://otakudesu.best",
    "https://otakudesu.cl",
    "https://otakudesu.digital",
];

#[derive(Clone, Serialize)]
struct ServerItem {
    #[serde(rename = "serverName")]
    server_name: String,
    quality: String,
    url: String,
    #[serde(rename = "embedUrl")]
    embed_url: String,
}

#[derive(Clone, Serialize)]
struct EpisodeItem {
    number: u32,
    title: String,
    duration: String,
    synopsis: String,
    thumbnail: String,
    url: String,
    #[serde(rename = "embedUrl")]
    embed_url: String,
    servers: Vec<ServerItem>,
}

#[derive(Serialize)]
struct EpisodeFile {
    id: String,
    title: String,
    total: usize,
    episodes: Vec<EpisodeItem>,
}

fn default_headers() -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(
        USER_AGENT,
        HeaderValue::from_static(
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        ),
    );
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8"),
    );
    headers.insert(
        ACCEPT_LANGUAGE,
        HeaderValue::from_static("id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7"),
    );
    headers
}

fn build_client(follow_redirects: bool, timeout_secs: u64) -> Client {
    let mut builder = Client::builder()
        .default_headers(default_headers())
        .timeout(std::time::Duration::from_secs(timeout_secs));
    if !follow_redirects {
        builder = builder.redirect(Policy::none());
    }
    builder.build().unwrap()
}

async fn detect_active_origin(client: &Client) -> Option<String> {
    for origin in CANDIDATE_ORIGINS {
        let ref_val = format!("{}/", origin);
        if let Ok(resp) = client
            .get(*origin)
            .header(REFERER, &ref_val)
            .timeout(std::time::Duration::from_secs(7))
            .send()
            .await
        {
            if resp.status().is_success() {
                println!("Domain Otakudesu aktif terdeteksi: {}", origin);
                return Some(origin.to_string());
            }
        }
    }
    None
}

fn normalize_title(s: &str) -> String {
    let lower = s.to_lowercase();
    let re_strip = Regex::new(r"subtitle indonesia|sub indo|\(tv\)|\[.*?\]|\(.*?\)").unwrap();
    let s1 = re_strip.replace_all(&lower, "").to_string();
    let re_s2 = Regex::new(r"\b2nd season\b|\bseason 2\b|\bs2\b|\bii\b").unwrap();
    let s2 = re_s2.replace_all(&s1, "s2").to_string();
    let re_s3 = Regex::new(r"\b3rd season\b|\bseason 3\b|\bs3\b|\biii\b").unwrap();
    let s3 = re_s3.replace_all(&s2, "s3").to_string();
    let re_s4 = Regex::new(r"\b4th season\b|\bseason 4\b|\bs4\b|\biv\b").unwrap();
    let s4 = re_s4.replace_all(&s3, "s4").to_string();
    let re_non = Regex::new(r"[^a-z0-9]+").unwrap();
    re_non.replace_all(&s4, " ").trim().to_string()
}

fn similarity(a: &str, b: &str) -> f64 {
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
    let hit = wa.intersection(&wb).count() as f64;
    hit / (wa.len().max(wb.len()) as f64)
}

fn map_quality(label: &str) -> String {
    let lower = label.to_lowercase();
    if lower.contains("1080") {
        "1080p FHD".to_string()
    } else if lower.contains("720") {
        "720p HD".to_string()
    } else {
        "480p SD".to_string()
    }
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

fn to_mega_embed_url(raw: &str) -> Option<String> {
    if raw.is_empty() {
        return None;
    }
    let re_modern = Regex::new(r"(?i)https?://mega\.nz/(?:file|embed)/([a-zA-Z0-9_-]+#[a-zA-Z0-9_-]+)").unwrap();
    if let Some(cap) = re_modern.captures(raw) {
        return Some(format!("https://mega.nz/embed/{}", &cap[1]));
    }
    let re_legacy = Regex::new(r"(?i)https?://mega\.nz/#!([a-zA-Z0-9_-]+)!([a-zA-Z0-9_-]+)").unwrap();
    if let Some(cap) = re_legacy.captures(raw) {
        return Some(format!("https://mega.nz/embed/{}#{}", &cap[1], &cap[2]));
    }
    None
}

fn is_blocked_host(url_str: &str) -> bool {
    let Ok(parsed) = Url::parse(url_str) else {
        return true;
    };
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    host.contains("desustream") || host.contains("odstream") || host.contains("safelinku")
}

async fn resolve_mega_link(no_redirect: &Client, href: &str, referer: &str) -> Option<String> {
    let re_m = Regex::new(r"(?i)https?://mega\.nz/(?:file|embed)/[a-zA-Z0-9_-]+#[a-zA-Z0-9_-]+").unwrap();
    let re_l = Regex::new(r"(?i)https?://mega\.nz/#![a-zA-Z0-9_-]+![a-zA-Z0-9_-]+").unwrap();
    let mut current = href.to_string();

    for _ in 0..6 {
        if let Some(direct) = to_mega_embed_url(&current) {
            return Some(direct);
        }
        if let Ok(parsed) = Url::parse(&current) {
            for (_, val) in parsed.query_pairs() {
                if let Some(p1) = to_mega_embed_url(&val) {
                    return Some(p1);
                }
                if let Ok(decoded) = B64.decode(val.as_bytes()) {
                    let s = String::from_utf8_lossy(&decoded);
                    if let Some(p2) = to_mega_embed_url(&s) {
                        return Some(p2);
                    }
                }
            }
        }
        let resp = no_redirect
            .get(&current)
            .header(REFERER, referer)
            .send()
            .await
            .ok()?;
        let status = resp.status();
        if status.is_redirection() {
            let loc = resp.headers().get(LOCATION)?.to_str().ok()?;
            current = Url::parse(&current).ok()?.join(loc).ok()?.to_string();
            continue;
        }
        if !status.is_success() {
            return None;
        }
        let html = resp.text().await.ok()?;
        if let Some(m) = re_m.find(&html).or_else(|| re_l.find(&html)) {
            return to_mega_embed_url(m.as_str());
        }
        return None;
    }
    None
}

fn extract_mirror_actions(html: &str) -> Option<(String, String)> {
    let re_all = Regex::new(r#"(?i)action\s*:\s*["']([a-f0-9]{16,})["']"#).unwrap();
    let mut unique = Vec::new();
    for cap in re_all.captures_iter(html) {
        let a = cap[1].to_string();
        if !unique.contains(&a) {
            unique.push(a);
        }
    }
    if unique.len() >= 2 {
        return Some((unique[0].clone(), unique[1].clone()));
    }
    None
}

async fn scrape_episode(
    client: &Client,
    no_redirect: &Client,
    base_origin: &str,
    ep_number: u32,
    ep_url: &str,
    anime_title: &str,
) -> Option<EpisodeItem> {
    let html = client
        .get(ep_url)
        .header(REFERER, format!("{}/", base_origin))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .text()
        .await
        .ok()?;

    let mut servers = Vec::new();
    let mut seen_urls = HashSet::new();

    let (mirrors, megas, actions) = {
        let doc = Html::parse_document(&html);
        let main_sel = Selector::parse(".responsive-embed-stream iframe, .player-embed iframe, #pembed iframe").unwrap();
        if let Some(ifr) = doc.select(&main_sel).next() {
            if let Some(src) = ifr.value().attr("src") {
                if src.starts_with("http") && !is_blocked_host(src) && seen_urls.insert(src.to_string()) {
                    servers.push(ServerItem {
                        server_name: "Otakudesu Stream 720p".to_string(),
                        quality: "720p HD".to_string(),
                        url: src.to_string(),
                        embed_url: src.to_string(),
                    });
                }
            }
        }

        let re_bad_name = Regex::new(r"(?i)desu|odstream").unwrap();
        let ul_sel = Selector::parse(".mirrorstream ul").unwrap();
        let a_sel = Selector::parse("li a[data-content]").unwrap();
        let mut ms = Vec::new();
        for ul in doc.select(&ul_sel) {
            let cls = ul.value().attr("class").unwrap_or("").to_string();
            for a in ul.select(&a_sel) {
                let name = a.text().collect::<String>().trim().to_string();
                let mirror_name = if name.is_empty() { "Mirror".to_string() } else { name };
                if re_bad_name.is_match(&mirror_name) {
                    continue;
                }
                let dc = a.value().attr("data-content").unwrap_or("").to_string();
                if !dc.is_empty() {
                    ms.push((cls.clone(), mirror_name, dc));
                }
            }
        }

        let dl_sel = Selector::parse(".download ul li").unwrap();
        let strong_sel = Selector::parse("strong").unwrap();
        let link_sel = Selector::parse("a").unwrap();
        let re_mega = Regex::new(r"(?i)mega").unwrap();
        let mut mgs = Vec::new();
        for li in doc.select(&dl_sel) {
            let q_txt = li
                .select(&strong_sel)
                .next()
                .map(|el| el.text().collect::<String>())
                .unwrap_or_default();
            for a in li.select(&link_sel) {
                if re_mega.is_match(&a.text().collect::<String>()) {
                    if let Some(href) = a.value().attr("href") {
                        mgs.push((q_txt.clone(), href.to_string()));
                        break;
                    }
                }
            }
        }

        (ms, mgs, extract_mirror_actions(&html))
    };

    if let Some((nonce_act, embed_act)) = actions {
        let ajax_url = format!("{}/wp-admin/admin-ajax.php", base_origin);
        let nonce_val = match client
            .post(&ajax_url)
            .header(REFERER, ep_url)
            .header("X-Requested-With", "XMLHttpRequest")
            .form(&[("action", nonce_act.as_str())])
            .timeout(std::time::Duration::from_secs(8))
            .send()
            .await
        {
            Ok(r) => r
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| v.get("data").and_then(|d| d.as_str()).map(|s| s.to_string()))
                .unwrap_or_default(),
            Err(_) => String::new(),
        };

        if !nonce_val.is_empty() {
            let re_src = Regex::new(r#"(?i)src=["']([^"']+)["']"#).unwrap();
            for (q_cls, mirror_name, data_content) in mirrors {
                let quality = map_quality(if q_cls.is_empty() { &mirror_name } else { &q_cls });
                let Ok(decoded) = B64.decode(data_content.as_bytes()) else { continue };
                let Ok(mut payload) = serde_json::from_slice::<BTreeMap<String, Value>>(&decoded) else { continue };
                payload.insert("nonce".to_string(), json!(nonce_val));
                payload.insert("action".to_string(), json!(embed_act));
                let form: Vec<(String, String)> = payload
                    .into_iter()
                    .map(|(k, v)| {
                        let s = match v {
                            Value::String(s) => s,
                            other => other.to_string(),
                        };
                        (k, s)
                    })
                    .collect();
                let Ok(res) = client
                    .post(&ajax_url)
                    .header(REFERER, ep_url)
                    .header("X-Requested-With", "XMLHttpRequest")
                    .form(&form)
                    .timeout(std::time::Duration::from_secs(8))
                    .send()
                    .await
                else { continue };
                let Ok(ev) = res.json::<Value>().await else { continue };
                let Some(b64) = ev.get("data").and_then(|d| d.as_str()) else { continue };
                let Ok(bytes) = B64.decode(b64.as_bytes()) else { continue };
                let frag = String::from_utf8_lossy(&bytes);
                if let Some(cap) = re_src.captures(&frag) {
                    let embed_url = cap[1].to_string();
                    if embed_url.starts_with("http") && !is_blocked_host(&embed_url) && seen_urls.insert(embed_url.clone()) {
                        let q_short = quality.split(' ').next().unwrap_or("720p");
                        servers.push(ServerItem {
                            server_name: format!("Otakudesu {} ({})", mirror_name, q_short),
                            quality,
                            url: embed_url.clone(),
                            embed_url,
                        });
                    }
                }
            }
        }
    }

    for (q_txt, href) in megas {
        if let Some(mega_url) = resolve_mega_link(no_redirect, &href, ep_url).await {
            if seen_urls.insert(mega_url.clone()) {
                let quality = map_quality(&q_txt);
                let q_short = quality.split(' ').next().unwrap_or("720p");
                servers.push(ServerItem {
                    server_name: format!("Mega.nz ({})", q_short),
                    quality,
                    url: mega_url.clone(),
                    embed_url: mega_url,
                });
            }
        }
    }

    if servers.is_empty() {
        return None;
    }

    let first_url = servers[0].embed_url.clone();
    Some(EpisodeItem {
        number: ep_number,
        title: format!("{} Episode {} Subtitle Indonesia", anime_title, ep_number),
        duration: "24m".to_string(),
        synopsis: format!("{} Episode {} Sub Indo", anime_title, ep_number),
        thumbnail: String::new(),
        url: first_url.clone(),
        embed_url: first_url,
        servers,
    })
}

async fn search_otakudesu(client: &Client, base_origin: &str, query: &str) -> Option<(String, String, f64)> {
    let url = format!("{}/?s={}&post_type=anime", base_origin, encode_query(query));
    let html = client
        .get(&url)
        .header(REFERER, format!("{}/", base_origin))
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .text()
        .await
        .ok()?;
    let doc = Html::parse_document(&html);
    let sel = Selector::parse(".chivsrc li h2 a, .page ul li h2 a").unwrap();
    let mut best: Option<(String, String, f64)> = None;
    let mut best_score = 0.0;

    for el in doc.select(&sel) {
        let title = el.text().collect::<String>().trim().to_string();
        let href = el.value().attr("href").unwrap_or("").to_string();
        if href.is_empty() || !href.contains("/anime/") {
            continue;
        }
        let score = similarity(query, &title);
        if score > best_score {
            best_score = score;
            best = Some((title, href, score));
        }
    }
    if best_score >= 0.65 {
        best
    } else {
        None
    }
}

#[tokio::main]
async fn main() {
    let dir_arg = env::args()
        .find(|a| a.starts_with("--dir="))
        .map(|a| a.trim_start_matches("--dir=").to_string())
        .unwrap_or_else(|| "../public".to_string());
    let web_root = PathBuf::from(&dir_arg);
    let catalog_path = web_root.join("catalog.json");
    let out_dir = web_root.join("episodes-otakudesu");
    let _ = fs::create_dir_all(&out_dir).await;

    let client = build_client(true, 12);
    let no_redirect = build_client(false, 9);

    let Some(base_origin) = detect_active_origin(&client).await else {
        eprintln!("Semua domain Otakudesu tidak terjangkau dari jaringan terminal saat ini.");
        std::process::exit(1);
    };

    let raw = fs::read_to_string(&catalog_path)
        .await
        .expect("gagal baca catalog.json");
    let catalog: Vec<Value> = serde_json::from_str(&raw).expect("catalog.json tidak valid");
    println!("Memulai scraping cadangan Otakudesu (Rust paralel) untuk {} judul...", catalog.len());

    let sem = Arc::new(Semaphore::new(4));
    let total_matched = Arc::new(Mutex::new(0usize));
    let mut handles = Vec::new();

    for item in catalog {
        let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let title = item.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if id.is_empty() || title.is_empty() {
            continue;
        }
        let out_file = out_dir.join(format!("{}.json", id));
        if out_file.exists() {
            continue;
        }
        let client = client.clone();
        let no_redirect = no_redirect.clone();
        let base_origin = base_origin.clone();
        let sem = sem.clone();
        let total_matched = total_matched.clone();

        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire().await.unwrap();
            let Some((found_title, found_href, score)) = search_otakudesu(&client, &base_origin, &title).await else {
                return;
            };
            println!("[MATCH] {} -> {} ({}%)", title, found_title, (score * 100.0).round() as i32);

            let Ok(s_resp) = client
                .get(&found_href)
                .header(REFERER, format!("{}/", base_origin))
                .send()
                .await
            else { return };
            let Ok(s_html) = s_resp.text().await else { return };

            let ep_list: Vec<(u32, String)> = {
                let doc = Html::parse_document(&s_html);
                let sel = Selector::parse(".episodelist ul li a").unwrap();
                let re_batch = Regex::new(r"(?i)batch").unwrap();
                let re_ep_t = Regex::new(r"(?i)Episode\s*(\d+)").unwrap();
                let re_ep_h = Regex::new(r"(?i)episode-(\d+)").unwrap();
                let mut map: BTreeMap<u32, String> = BTreeMap::new();
                for el in doc.select(&sel) {
                    let href = el.value().attr("href").unwrap_or("").to_string();
                    let txt = el.text().collect::<String>().trim().to_string();
                    if href.is_empty() || re_batch.is_match(&txt) || re_batch.is_match(&href) {
                        continue;
                    }
                    if let Some(cap) = re_ep_t.captures(&txt).or_else(|| re_ep_h.captures(&href)) {
                        if let Ok(n) = cap[1].parse::<u32>() {
                            map.entry(n).or_insert(href);
                        }
                    }
                }
                map.into_iter().collect()
            };

            if ep_list.is_empty() {
                return;
            }

            let mut episodes = Vec::new();
            for (num, url) in ep_list {
                if let Some(ep) = scrape_episode(&client, &no_redirect, &base_origin, num, &url, &title).await {
                    println!("  [+] {} Ep {} ({} srv)", title, num, ep.servers.len());
                    episodes.push(ep);
                }
            }

            if !episodes.is_empty() {
                let out = EpisodeFile {
                    id,
                    title,
                    total: episodes.len(),
                    episodes,
                };
                if let Ok(json_str) = serde_json::to_string_pretty(&out) {
                    let _ = fs::write(&out_file, json_str).await;
                    *total_matched.lock().await += 1;
                }
            }
        }));
    }

    for h in handles {
        let _ = h.await;
    }

    println!(
        "\nSelesai! Total anime dengan server Otakudesu + Mega.nz: {}",
        *total_matched.lock().await
    );
}
