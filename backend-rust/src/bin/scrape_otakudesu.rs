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
use tokio::sync::Semaphore;

#[derive(Clone, Serialize)]
struct ServerItem {
    #[serde(rename = "serverName")]
    server_name: String,
    quality: String,
    url: String,
    #[serde(rename = "embedUrl")]
    embed_url: String,
}

#[derive(Clone)]
struct RankedServer {
    item: ServerItem,
    q_rank: i32,
    score: i32,
}

#[derive(Clone, Serialize)]
struct EpisodeOutput {
    number: u32,
    title: String,
    url: String,
    #[serde(rename = "embedUrl")]
    embed_url: String,
    #[serde(rename = "url720p")]
    url_720p: String,
    #[serde(rename = "url480p")]
    url_480p: String,
    servers: Vec<ServerItem>,
}

#[derive(Serialize)]
struct SeriesOutput {
    title: String,
    total: usize,
    episodes: Vec<EpisodeOutput>,
}

fn default_headers(origin: &str) -> HeaderMap {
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
    if let Ok(val) = HeaderValue::from_str(&format!("{}/", origin)) {
        headers.insert(REFERER, val);
    }
    headers
}

fn build_client(origin: &str, follow_redirects: bool) -> Client {
    let mut builder = Client::builder()
        .default_headers(default_headers(origin))
        .timeout(std::time::Duration::from_secs(15));
    if !follow_redirects {
        builder = builder.redirect(Policy::none());
    }
    builder.build().unwrap()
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

fn quality_rank(label: &str) -> i32 {
    let lower = label.to_lowercase();
    if lower.contains("1080") {
        4
    } else if lower.contains("720") {
        3
    } else if lower.contains("480") {
        2
    } else if lower.contains("360") {
        1
    } else {
        0
    }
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

fn is_blocked_embed_host(url_str: &str) -> bool {
    let Ok(parsed) = Url::parse(url_str) else {
        return true;
    };
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    host.contains("desustream") || host.contains("odstream")
}

async fn resolve_mega_download_link(no_redirect: &Client, href: &str, referer: &str) -> Option<String> {
    if let Some(direct) = to_mega_embed_url(href) {
        return Some(direct);
    }
    if let Ok(parsed) = Url::parse(href) {
        for (_, val) in parsed.query_pairs() {
            if let Some(from_param) = to_mega_embed_url(&val) {
                return Some(from_param);
            }
            if let Ok(decoded) = B64.decode(val.as_bytes()) {
                let s = String::from_utf8_lossy(&decoded);
                if let Some(from_b64) = to_mega_embed_url(&s) {
                    return Some(from_b64);
                }
            }
        }
    }
    let re_m = Regex::new(r"(?i)https?://mega\.nz/(?:file|embed)/[a-zA-Z0-9_-]+#[a-zA-Z0-9_-]+").unwrap();
    let re_l = Regex::new(r"(?i)https?://mega\.nz/#![a-zA-Z0-9_-]+![a-zA-Z0-9_-]+").unwrap();
    let mut current = href.to_string();
    for _ in 0..6 {
        if let Some(direct) = to_mega_embed_url(&current) {
            return Some(direct);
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
    let re_nonce = Regex::new(r#"data\s*:\s*\{\s*action\s*:\s*["']([a-zA-Z0-9_-]+)["']\s*\}"#).unwrap();
    let re_embed = Regex::new(r#"nonce\s*:\s*[a-zA-Z0-9_$]+\s*,\s*action\s*:\s*["']([a-zA-Z0-9_-]+)["']"#).unwrap();
    if let (Some(n), Some(e)) = (re_nonce.captures(html), re_embed.captures(html)) {
        return Some((n[1].to_string(), e[1].to_string()));
    }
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
    ep_number: u32,
    episode_url: &str,
    anime_title: &str,
) -> Option<EpisodeOutput> {
    let html = client
        .get(episode_url)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .text()
        .await
        .ok()?;

    let (clean_title, mega_links, mirror_links, actions) = {
        let doc = Html::parse_document(&html);
        let h1_sel = Selector::parse("h1.posttl, h1.entry-title").unwrap();
        let raw_title = doc
            .select(&h1_sel)
            .next()
            .map(|el| el.text().collect::<String>().trim().to_string())
            .unwrap_or_else(|| format!("{} Episode {}", anime_title, ep_number));
        let escaped = regex::escape(anime_title);
        let re_prefix = Regex::new(&format!(r"(?i)^{}\s*", escaped)).unwrap();
        let re_suffix = Regex::new(r"(?i)\s*Subtitle Indonesia.*$").unwrap();
        let t1 = re_prefix.replace(&raw_title, "");
        let t2 = re_suffix.replace(&t1, "").trim().to_string();

        let re_mkv = Regex::new(r"(?i)mkv").unwrap();
        let re_q = Regex::new(r"(?i)(\d+p)").unwrap();
        let re_mega = Regex::new(r"(?i)mega").unwrap();
        let dl_sel = Selector::parse(".download ul li").unwrap();
        let strong_sel = Selector::parse("strong").unwrap();
        let a_sel = Selector::parse("a").unwrap();
        let mut megas = Vec::new();
        for li in doc.select(&dl_sel) {
            let res_label = li
                .select(&strong_sel)
                .next()
                .map(|el| el.text().collect::<String>().trim().to_string())
                .unwrap_or_default();
            if res_label.is_empty() || re_mkv.is_match(&res_label) {
                continue;
            }
            let q_label = re_q
                .captures(&res_label)
                .map(|c| c[1].to_string())
                .unwrap_or_else(|| "720p".to_string());
            for a in li.select(&a_sel) {
                let txt = a.text().collect::<String>();
                if re_mega.is_match(&txt) {
                    if let Some(href) = a.value().attr("href") {
                        let h = href.trim();
                        if !h.is_empty() {
                            megas.push((q_label.clone(), h.to_string()));
                            break;
                        }
                    }
                }
            }
        }

        let ul_sel = Selector::parse(".mirrorstream ul").unwrap();
        let ma_sel = Selector::parse("li a[data-content]").unwrap();
        let re_mq = Regex::new(r"(?i)m(\d+p)").unwrap();
        let mut mirrors = Vec::new();
        for ul in doc.select(&ul_sel) {
            let cls = ul.value().attr("class").unwrap_or("");
            let q_label = re_mq
                .captures(cls)
                .map(|c| c[1].to_string())
                .unwrap_or_else(|| "720p".to_string());
            for a in ul.select(&ma_sel) {
                let dc = a.value().attr("data-content").unwrap_or("").trim().to_string();
                let label = a.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
                if !dc.is_empty() {
                    mirrors.push((q_label.clone(), if label.is_empty() { "Mirror".to_string() } else { label }, dc));
                }
            }
        }
        (t2, megas, mirrors, extract_mirror_actions(&html))
    };

    let mut scraped: Vec<RankedServer> = Vec::new();
    let mut seen = HashSet::new();

    for (q_label, href) in mega_links {
        if let Some(mega_embed) = resolve_mega_download_link(no_redirect, &href, episode_url).await {
            if seen.insert(mega_embed.clone()) {
                scraped.push(RankedServer {
                    item: ServerItem {
                        server_name: format!("Mega {}", q_label),
                        quality: map_quality(&q_label),
                        url: mega_embed.clone(),
                        embed_url: mega_embed,
                    },
                    q_rank: quality_rank(&q_label),
                    score: 40,
                });
            }
        }
    }

    if let Some((nonce_action, embed_action)) = actions {
        let origin = Url::parse(episode_url)
            .ok()
            .map(|u| u.origin().ascii_serialization())
            .unwrap_or_else(|| "https://otakudesu.show".to_string());
        let ajax_url = format!("{}/wp-admin/admin-ajax.php", origin);
        let nonce = client
            .post(&ajax_url)
            .header(REFERER, episode_url)
            .header("X-Requested-With", "XMLHttpRequest")
            .form(&[("action", nonce_action.as_str())])
            .send()
            .await
            .ok()
            .and_then(|r| if r.status().is_success() { Some(r) } else { None });
        let nonce_val = match nonce {
            Some(r) => r
                .json::<Value>()
                .await
                .ok()
                .and_then(|v| v.get("data").and_then(|d| d.as_str()).map(|s| s.to_string()))
                .unwrap_or_default(),
            None => String::new(),
        };

        if !nonce_val.is_empty() {
            for (q_label, label, data_content) in mirror_links {
                let Ok(decoded) = B64.decode(data_content.as_bytes()) else { continue };
                let Ok(mut payload) = serde_json::from_slice::<BTreeMap<String, Value>>(&decoded) else { continue };
                payload.insert("nonce".to_string(), json!(nonce_val));
                payload.insert("action".to_string(), json!(embed_action));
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
                    .header(REFERER, episode_url)
                    .header("X-Requested-With", "XMLHttpRequest")
                    .form(&form)
                    .send()
                    .await
                else { continue };
                if !res.status().is_success() {
                    continue;
                }
                let Ok(ev) = res.json::<Value>().await else { continue };
                let Some(b64) = ev.get("data").and_then(|d| d.as_str()) else { continue };
                let Ok(html_bytes) = B64.decode(b64.as_bytes()) else { continue };
                let frag = String::from_utf8_lossy(&html_bytes);
                let d = Html::parse_fragment(&frag);
                let isel = Selector::parse("iframe").unwrap();
                let Some(ifr) = d.select(&isel).next() else { continue };
                let raw_src = ifr.value().attr("src").unwrap_or("").trim();
                if raw_src.is_empty() {
                    continue;
                }
                let normalized = if raw_src.starts_with("//") {
                    format!("https:{}", raw_src)
                } else {
                    raw_src.to_string()
                };
                if is_blocked_embed_host(&normalized) {
                    continue;
                }
                let final_src = to_mega_embed_url(&normalized).unwrap_or(normalized);
                if !seen.insert(final_src.clone()) {
                    continue;
                }
                let mut chars = label.chars();
                let cap_label = match chars.next() {
                    Some(c) => format!("{}{}", c.to_uppercase(), chars.as_str()),
                    None => "Mirror".to_string(),
                };
                let score = if final_src.contains("mega.nz") { 40 } else { 120 };
                scraped.push(RankedServer {
                    item: ServerItem {
                        server_name: format!("{} {}", cap_label, q_label),
                        quality: map_quality(&q_label),
                        url: final_src.clone(),
                        embed_url: final_src,
                    },
                    q_rank: quality_rank(&q_label),
                    score,
                });
            }
        }
    }

    scraped.sort_by(|a, b| b.q_rank.cmp(&a.q_rank).then_with(|| b.score.cmp(&a.score)));

    let real_1080 = scraped.iter().find(|s| s.q_rank == 4);
    let real_720 = scraped.iter().find(|s| s.q_rank == 3).or(real_1080);
    let real_480 = scraped
        .iter()
        .find(|s| s.q_rank == 2)
        .or_else(|| scraped.iter().find(|s| s.q_rank == 1))
        .or(real_720);

    let main_url = real_1080
        .or(real_720)
        .or(real_480)
        .map(|s| s.item.embed_url.clone())
        .unwrap_or_default();
    let url_720p = real_720
        .or(real_480)
        .map(|s| s.item.embed_url.clone())
        .unwrap_or_default();
    let url_480p = real_480
        .or(real_720)
        .map(|s| s.item.embed_url.clone())
        .unwrap_or_default();

    Some(EpisodeOutput {
        number: ep_number,
        title: if clean_title.is_empty() {
            format!("Episode {}", ep_number)
        } else {
            clean_title
        },
        url: main_url.clone(),
        embed_url: main_url,
        url_720p,
        url_480p,
        servers: scraped.into_iter().map(|s| s.item).collect(),
    })
}

async fn resolve_series_data(client: &Client, entry_url: &str) -> Option<(String, Vec<(u32, String)>)> {
    let clean_entry = entry_url.split('?').next().unwrap_or(entry_url);
    let html = client
        .get(clean_entry)
        .send()
        .await
        .ok()?
        .error_for_status()
        .ok()?
        .text()
        .await
        .ok()?;

    let mut series_html = html.clone();
    if !clean_entry.contains("/anime/") {
        let series_href = {
            let doc = Html::parse_document(&html);
            let sel = Selector::parse(".flir a[href*=\"/anime/\"], a[href*=\"/anime/\"]").unwrap();
            doc.select(&sel)
                .next()
                .and_then(|el| el.value().attr("href"))
                .map(|s| s.to_string())
        };
        if let Some(href) = series_href {
            println!("Halaman seri ditemukan: {}", href);
            if let Ok(resp) = client.get(&href).send().await {
                if let Ok(txt) = resp.text().await {
                    series_html = txt;
                }
            }
        }
    }

    let doc = Html::parse_document(&series_html);
    let title_sel = Selector::parse(".jdlrx h1, h1.entry-title").unwrap();
    let raw_title = doc
        .select(&title_sel)
        .next()
        .map(|el| el.text().collect::<String>().trim().to_string())
        .unwrap_or_else(|| "Black Clover".to_string());
    let re_sub = Regex::new(r"(?i)\s*Subtitle Indonesia.*$").unwrap();
    let anime_title = re_sub.replace(&raw_title, "").trim().to_string();

    let ep_sel = Selector::parse(".episodelist ul li a, a[href*=\"/episode/\"]").unwrap();
    let re_batch = Regex::new(r"(?i)batch").unwrap();
    let re_ep_t = Regex::new(r"(?i)Episode\s*(\d+)").unwrap();
    let re_ep_h = Regex::new(r"(?i)episode-(\d+)").unwrap();
    let mut map: BTreeMap<u32, String> = BTreeMap::new();

    for el in doc.select(&ep_sel) {
        let href = el.value().attr("href").unwrap_or("").trim();
        let text = el.text().collect::<String>().trim().to_string();
        if href.is_empty() || re_batch.is_match(&text) || re_batch.is_match(href) {
            continue;
        }
        if let Some(cap) = re_ep_t.captures(&text).or_else(|| re_ep_h.captures(href)) {
            if let Ok(num) = cap[1].parse::<u32>() {
                map.entry(num).or_insert_with(|| href.to_string());
            }
        }
    }

    if map.is_empty() && !clean_entry.contains("/anime/") {
        let num = re_ep_h
            .captures(clean_entry)
            .and_then(|c| c[1].parse::<u32>().ok())
            .unwrap_or(1);
        return Some((anime_title, vec![(num, clean_entry.to_string())]));
    }
    if map.is_empty() {
        return None;
    }
    Some((anime_title, map.into_iter().collect()))
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let input_url = args
        .first()
        .cloned()
        .unwrap_or_else(|| "https://otakudesu.show/anime/chii-fuyo-sub-indo/".to_string());
    let output_path = PathBuf::from(
        args.get(1)
            .cloned()
            .unwrap_or_else(|| "../public/black-clover.json".to_string()),
    );
    let origin = Url::parse(&input_url)
        .ok()
        .map(|u| u.origin().ascii_serialization())
        .unwrap_or_else(|| "https://otakudesu.show".to_string());

    let client = build_client(&origin, true);
    let no_redirect = build_client(&origin, false);

    println!("Memproses Otakudesu: {} ...", input_url);
    let Some((anime_title, sorted_episodes)) = resolve_series_data(&client, &input_url).await else {
        eprintln!("Gagal menemukan episode di {}", input_url);
        return;
    };
    println!("Judul: {} | Ditemukan {} episode.", anime_title, sorted_episodes.len());

    let sem = Arc::new(Semaphore::new(4));
    let mut handles = Vec::new();
    for (num, url) in sorted_episodes {
        let client = client.clone();
        let no_redirect = no_redirect.clone();
        let sem = sem.clone();
        let title = anime_title.clone();
        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire().await.unwrap();
            let res = scrape_episode(&client, &no_redirect, num, &url, &title).await;
            if let Some(ref data) = res {
                let names: Vec<String> = data.servers.iter().map(|s| s.server_name.clone()).collect();
                let label = if names.is_empty() {
                    "kosong".to_string()
                } else {
                    names.join(" | ")
                };
                println!("[OK] Ep {}: {}", num, label);
            } else {
                eprintln!("[ERR] Ep {}: gagal scrape", num);
            }
            res
        }));
    }

    let mut episodes = Vec::new();
    for h in handles {
        if let Ok(Some(ep)) = h.await {
            episodes.push(ep);
        }
    }
    episodes.sort_by_key(|e| e.number);

    let output = SeriesOutput {
        title: anime_title,
        total: episodes.len(),
        episodes,
    };

    if let Some(parent) = output_path.parent() {
        let _ = fs::create_dir_all(parent).await;
    }
    if let Ok(json_str) = serde_json::to_string_pretty(&output) {
        let _ = fs::write(&output_path, json_str).await;
        println!("Selesai! Tersimpan ke {}", output_path.display());
    }
}
