use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, REFERER, USER_AGENT};
use reqwest::Client;
use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::env;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::fs;
use tokio::sync::{Mutex, Semaphore};

const OTAKU_BASE: &str = "https://otakudesu.show";
const SAMEHA_BASE: &str = "https://samehadaku.li";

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

fn slugify(text: &str) -> String {
    let re_sub = Regex::new(r"(?i)\b(subtitle indonesia|sub indo)\b").unwrap();
    let re_non = Regex::new(r"[^a-z0-9]+").unwrap();
    let lower = text.to_lowercase();
    let cleaned = re_sub.replace_all(&lower, "");
    re_non
        .replace_all(&cleaned, "-")
        .trim_matches('-')
        .to_string()
}

fn normalize_quality(raw: &str) -> String {
    let lower = raw.to_lowercase();
    if lower.contains("1080") {
        "1080p FHD".to_string()
    } else if lower.contains("720") {
        "720p HD".to_string()
    } else {
        "480p SD".to_string()
    }
}

fn build_client() -> Client {
    let mut headers = HeaderMap::new();
    headers.insert(
        USER_AGENT,
        HeaderValue::from_static(
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        ),
    );
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8"),
    );
    headers.insert(
        ACCEPT_LANGUAGE,
        HeaderValue::from_static("id-ID,id;q=0.9,en-US;q=0.8,en;q=0.7"),
    );
    Client::builder()
        .default_headers(headers)
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .unwrap()
}

async fn fetch_text(client: &Client, url: &str, referer: &str) -> Option<String> {
    client
        .get(url)
        .header(REFERER, referer)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .text()
        .await
        .ok()
}

fn parse_ep_num(text: &str, href: &str) -> f64 {
    let re_t = Regex::new(r"(?i)episode\s*(\d+(?:\.\d+)?)").unwrap();
    let re_h = Regex::new(r"(?i)-episode-(\d+(?:\.\d+)?)").unwrap();
    re_t.captures(text)
        .or_else(|| re_h.captures(href))
        .and_then(|c| c.get(1))
        .and_then(|m| m.as_str().parse::<f64>().ok())
        .unwrap_or(0.0)
}

fn encode_query(input: &str) -> String {
    let mut out = String::new();
    for b in input.bytes() {
        match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

async fn find_otaku_url(client: &Client, title: &str) -> Option<String> {
    let re_paren = Regex::new(r"\([^)]*\)").unwrap();
    let clean_title = re_paren.replace_all(title, "").trim().to_string();
    let url = format!("{}/?s={}&post_type=anime", OTAKU_BASE, encode_query(&clean_title));
    let html = fetch_text(client, &url, OTAKU_BASE).await?;
    let doc = Html::parse_document(&html);
    let sel = Selector::parse("a[href*=\"/anime/\"]").unwrap();
    let re_anime = Regex::new(r"/anime/[^/]+/?$").unwrap();
    let target = slugify(title);
    let mut best: Option<String> = None;

    for el in doc.select(&sel) {
        let href = el.value().attr("href").unwrap_or("").split('?').next().unwrap_or("").trim();
        if !re_anime.is_match(href) {
            continue;
        }
        let text = el.text().collect::<String>();
        if best.is_none() {
            best = Some(href.to_string());
        }
        if slugify(&text) == target || href.contains(&target) {
            return Some(href.to_string());
        }
    }
    best
}

async fn get_otaku_episodes(
    client: &Client,
    anime_url: &str,
    existing: &HashSet<i64>,
) -> (bool, Vec<(f64, String, Vec<Server>)>) {
    let Some(html) = fetch_text(client, anime_url, OTAKU_BASE).await else {
        return (false, vec![]);
    };
    let (is_completed, ep_links) = {
        let doc = Html::parse_document(&html);
        let mut completed = false;
        let info_sel = Selector::parse(".infozingle p").unwrap();
        let re_status = Regex::new(r"(?i)status\s*:").unwrap();
        let re_comp = Regex::new(r"(?i)completed").unwrap();
        for el in doc.select(&info_sel) {
            let t = el.text().collect::<String>();
            if re_status.is_match(&t) && re_comp.is_match(&t) {
                completed = true;
            }
        }
        let ep_sel = Selector::parse(".episodelist ul li a[href*=\"/episode/\"]").unwrap();
        let mut links = Vec::new();
        for el in doc.select(&ep_sel) {
            let href = el.value().attr("href").unwrap_or("").split('?').next().unwrap_or("").trim().to_string();
            let title = el.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
            let num = parse_ep_num(&title, &href);
            if num > 0.0 && !href.is_empty() && !existing.contains(&((num * 10.0) as i64)) {
                links.push((num, title, href));
            }
        }
        links.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
        (completed, links)
    };

    let re_bad = Regex::new(r"(?i)desustream|desudrive|odstream").unwrap();
    let re_res = Regex::new(r"(?i)m(1080p|720p|480p|360p)").unwrap();
    let re_act = Regex::new(r#"(?i)action\s*:\s*["']([a-f0-9]{32})["']"#).unwrap();
    let mut results = Vec::new();

    for (num, ep_title, ep_url) in ep_links {
        let Some(ep_html) = fetch_text(client, &ep_url, anime_url).await else {
            continue;
        };
        let mut servers = Vec::new();
        let mut seen = HashSet::new();
        let (mirrors, actions) = {
            let doc = Html::parse_document(&ep_html);
            let def_sel = Selector::parse("#embed_holder iframe, #pembed iframe").unwrap();
            if let Some(el) = doc.select(&def_sel).next() {
                if let Some(src) = el.value().attr("src") {
                    if src.starts_with("http") && !re_bad.is_match(src) && seen.insert(src.to_string()) {
                        servers.push(Server {
                            server_name: "[Otakudesu] Default 720p".to_string(),
                            quality: "720p HD".to_string(),
                            url: src.to_string(),
                            embed_url: src.to_string(),
                        });
                    }
                }
            }
            let ul_sel = Selector::parse(".mirrorstream ul").unwrap();
            let a_sel = Selector::parse("li a[data-content]").unwrap();
            let mut ms = Vec::new();
            for ul in doc.select(&ul_sel) {
                let cls = ul.value().attr("class").unwrap_or("");
                let res = re_res
                    .captures(cls)
                    .and_then(|c| c.get(1))
                    .map(|m| m.as_str().to_string())
                    .unwrap_or_else(|| "720p".to_string());
                for a in ul.select(&a_sel) {
                    let provider = a.text().collect::<String>().trim().to_string();
                    let data = a.value().attr("data-content").unwrap_or("").to_string();
                    if !data.is_empty() {
                        ms.push((if provider.is_empty() { "Mirror".to_string() } else { provider }, res.clone(), data));
                    }
                }
            }
            let mut acts = Vec::new();
            for cap in re_act.captures_iter(&ep_html) {
                let a = cap[1].to_string();
                if !acts.contains(&a) {
                    acts.push(a);
                }
            }
            (ms, acts)
        };

        if !mirrors.is_empty() {
            let nonce_act = actions.first().cloned().unwrap_or_else(|| "aa1208d27f29ca340c92c66d1926f13f".to_string());
            let player_act = actions.get(1).cloned().unwrap_or_else(|| "2a3505c93b0035d3f455df82bf976b84".to_string());
            let ajax_url = format!("{}/wp-admin/admin-ajax.php", OTAKU_BASE);
            if let Ok(resp) = client
                .post(&ajax_url)
                .header(REFERER, &ep_url)
                .header("X-Requested-With", "XMLHttpRequest")
                .form(&[("action", nonce_act.as_str())])
                .send()
                .await
            {
                if let Ok(val) = resp.json::<Value>().await {
                    let nonce = val.get("data").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    if !nonce.is_empty() {
                        for (provider, res_label, data_content) in mirrors.into_iter().take(8) {
                            let Ok(decoded) = B64.decode(data_content.as_bytes()) else { continue };
                            let Ok(mut payload) = serde_json::from_slice::<BTreeMap<String, Value>>(&decoded) else { continue };
                            payload.insert("nonce".to_string(), json!(nonce));
                            payload.insert("action".to_string(), json!(player_act));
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
                            if let Ok(pr) = client
                                .post(&ajax_url)
                                .header(REFERER, &ep_url)
                                .header("X-Requested-With", "XMLHttpRequest")
                                .form(&form)
                                .send()
                                .await
                            {
                                if let Ok(pv) = pr.json::<Value>().await {
                                    if let Some(b64) = pv.get("data").and_then(|v| v.as_str()) {
                                        if let Ok(html_bytes) = B64.decode(b64.as_bytes()) {
                                            let iframe_html = String::from_utf8_lossy(&html_bytes);
                                            let d = Html::parse_fragment(&iframe_html);
                                            let isel = Selector::parse("iframe").unwrap();
                                            if let Some(ifr) = d.select(&isel).next() {
                                                if let Some(src) = ifr.value().attr("src") {
                                                    if src.starts_with("http") && !re_bad.is_match(src) && seen.insert(src.to_string()) {
                                                        servers.push(Server {
                                                            server_name: format!("[Otakudesu] {} {}", provider, res_label),
                                                            quality: normalize_quality(&res_label),
                                                            url: src.to_string(),
                                                            embed_url: src.to_string(),
                                                        });
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        if !servers.is_empty() {
            results.push((num, ep_title, servers));
        }
    }

    (is_completed, results)
}

async fn find_sameha_url(client: &Client, title: &str) -> Option<String> {
    let re_paren = Regex::new(r"\([^)]*\)").unwrap();
    let clean_title = re_paren.replace_all(title, "").trim().to_string();
    let url = format!("{}/?s={}", SAMEHA_BASE, encode_query(&clean_title));
    let html = fetch_text(client, &url, SAMEHA_BASE).await?;
    let doc = Html::parse_document(&html);
    let sel = Selector::parse("a[href*=\"/anime/\"]").unwrap();
    let re_anime = Regex::new(r"/anime/[^/]+/?$").unwrap();
    let target = slugify(title);
    let mut best: Option<String> = None;

    for el in doc.select(&sel) {
        let href = el.value().attr("href").unwrap_or("").split('?').next().unwrap_or("").trim();
        if !re_anime.is_match(href) {
            continue;
        }
        let text = el.value().attr("title").map(|s| s.to_string()).unwrap_or_else(|| el.text().collect());
        if best.is_none() {
            best = Some(href.to_string());
        }
        if slugify(&text) == target || href.contains(&target) {
            return Some(href.to_string());
        }
    }
    best
}

async fn get_sameha_episodes(
    client: &Client,
    anime_url: &str,
    existing: &HashSet<i64>,
) -> Vec<(f64, String, Vec<Server>)> {
    let Some(html) = fetch_text(client, anime_url, SAMEHA_BASE).await else {
        return vec![];
    };
    let ep_links = {
        let doc = Html::parse_document(&html);
        let sel = Selector::parse(".lstepsiode ul li a, .eplister ul li a, .episodelist ul li a").unwrap();
        let mut links = Vec::new();
        for el in doc.select(&sel) {
            let href = el.value().attr("href").unwrap_or("").split('?').next().unwrap_or("").trim().to_string();
            if href.contains("/anime/") {
                continue;
            }
            let title = el.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
            let num = parse_ep_num(&title, &href);
            if num > 0.0 && !href.is_empty() && !existing.contains(&((num * 10.0) as i64)) {
                links.push((num, title, href));
            }
        }
        links.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());
        links
    };

    let mut results = Vec::new();
    for (num, ep_title, ep_url) in ep_links {
        let Some(ep_html) = fetch_text(client, &ep_url, anime_url).await else {
            continue;
        };
        let doc = Html::parse_document(&ep_html);
        let sel = Selector::parse("#player_embed iframe, .player-embed iframe, #pembed iframe").unwrap();
        if let Some(el) = doc.select(&sel).next() {
            if let Some(src) = el.value().attr("src") {
                if src.starts_with("http") {
                    results.push((
                        num,
                        ep_title,
                        vec![Server {
                            server_name: "[Samehadaku] Server 1 720p".to_string(),
                            quality: "720p HD".to_string(),
                            url: src.to_string(),
                            embed_url: src.to_string(),
                        }],
                    ));
                }
            }
        }
    }
    results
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
    let _ = fs::create_dir_all(&episodes_dir).await;

    let raw = fs::read_to_string(&catalog_path)
        .await
        .expect("gagal baca catalog.json");
    let catalog: Vec<Value> = serde_json::from_str(&raw).expect("catalog.json tidak valid");
    let ongoing_indices: Vec<usize> = catalog
        .iter()
        .enumerate()
        .filter(|(_, item)| {
            item.get("status")
                .and_then(|s| s.as_str())
                .map(|s| s.eq_ignore_ascii_case("ongoing"))
                .unwrap_or(false)
        })
        .map(|(i, _)| i)
        .collect();

    println!("Total anime On-Going dipantau (Rust paralel): {}", ongoing_indices.len());

    let client = build_client();
    let sem = Arc::new(Semaphore::new(4));
    let catalog_shared = Arc::new(Mutex::new(catalog));
    let updated_count = Arc::new(Mutex::new(0usize));
    let added_eps = Arc::new(Mutex::new(0usize));
    let mut handles = Vec::new();

    for idx in ongoing_indices {
        let client = client.clone();
        let sem = sem.clone();
        let catalog_shared = catalog_shared.clone();
        let updated_count = updated_count.clone();
        let added_eps = added_eps.clone();
        let episodes_dir = episodes_dir.clone();

        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire().await.unwrap();
            let (id, title, anime_type, thumb) = {
                let guard = catalog_shared.lock().await;
                let a = &guard[idx];
                (
                    a.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    a.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    a.get("type").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                    a.get("poster")
                        .or_else(|| a.get("banner"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                )
            };
            if id.is_empty() || title.is_empty() {
                return;
            }

            let ep_path = episodes_dir.join(format!("{}.json", id));
            let mut ep_data: EpisodeFile = match fs::read_to_string(&ep_path).await {
                Ok(s) => serde_json::from_str(&s).unwrap_or(EpisodeFile {
                    id: id.clone(),
                    title: title.clone(),
                    total: 0,
                    episodes: vec![],
                }),
                Err(_) => EpisodeFile {
                    id: id.clone(),
                    title: title.clone(),
                    total: 0,
                    episodes: vec![],
                },
            };

            let mut ep_map: BTreeMap<i64, Episode> = ep_data
                .episodes
                .into_iter()
                .map(|e| ((e.number * 10.0) as i64, e))
                .collect();
            let existing: HashSet<i64> = ep_map.keys().copied().collect();
            let mut got_new = false;
            let mut mark_completed = false;
            let duration = if anime_type == "Movie" { "1j 45m" } else { "24m" };

            if let Some(otaku_url) = find_otaku_url(&client, &title).await {
                let (completed, news) = get_otaku_episodes(&client, &otaku_url, &existing).await;
                if completed {
                    mark_completed = true;
                }
                for (num, ep_title, servers) in news {
                    let first = servers[0].embed_url.clone();
                    let srv_len = servers.len();
                    ep_map.insert(
                        (num * 10.0) as i64,
                        Episode {
                            number: num,
                            title: ep_title.clone(),
                            duration: duration.to_string(),
                            synopsis: format!("{} — {}", title, ep_title),
                            thumbnail: thumb.clone(),
                            url: first.clone(),
                            embed_url: first,
                            servers,
                        },
                    );
                    got_new = true;
                    *added_eps.lock().await += 1;
                    println!("  [+] {} -> Ep {} (Otakudesu: {} server)", title, num, srv_len);
                }
            }

            let current_existing: HashSet<i64> = ep_map.keys().copied().collect();
            if let Some(sameha_url) = find_sameha_url(&client, &title).await {
                let news = get_sameha_episodes(&client, &sameha_url, &current_existing).await;
                for (num, ep_title, servers) in news {
                    let first = servers[0].embed_url.clone();
                    ep_map.insert(
                        (num * 10.0) as i64,
                        Episode {
                            number: num,
                            title: ep_title.clone(),
                            duration: duration.to_string(),
                            synopsis: format!("{} — {}", title, ep_title),
                            thumbnail: thumb.clone(),
                            url: first.clone(),
                            embed_url: first,
                            servers,
                        },
                    );
                    got_new = true;
                    *added_eps.lock().await += 1;
                    println!("  [+] {} -> Ep {} (Samehadaku)", title, num);
                }
            }

            if got_new || mark_completed {
                let sorted: Vec<Episode> = ep_map.into_values().collect();
                let total = sorted.len();
                if got_new {
                    ep_data.episodes = sorted;
                    ep_data.total = total;
                    if let Ok(json_str) = serde_json::to_string_pretty(&ep_data) {
                        let _ = fs::write(&ep_path, json_str).await;
                    }
                    *updated_count.lock().await += 1;
                }
                let mut guard = catalog_shared.lock().await;
                if let Some(obj) = guard[idx].as_object_mut() {
                    if got_new {
                        obj.insert("totalEpisodes".to_string(), json!(total));
                    }
                    if mark_completed {
                        obj.insert("status".to_string(), json!("Completed"));
                        println!("  [OK] Status {} berubah jadi Completed", title);
                    }
                }
            }
        }));
    }

    for h in handles {
        let _ = h.await;
    }

    let uc = *updated_count.lock().await;
    let ae = *added_eps.lock().await;
    if uc > 0 {
        let guard = catalog_shared.lock().await;
        if let Ok(json_str) = serde_json::to_string_pretty(&*guard) {
            let _ = fs::write(&catalog_path, json_str).await;
        }
    }

    println!("Selesai! {} anime diperbarui (+{} episode baru).", uc, ae);
}
