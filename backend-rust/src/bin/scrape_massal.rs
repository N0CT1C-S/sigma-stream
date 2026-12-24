use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, LOCATION, REFERER, USER_AGENT};
use reqwest::redirect::Policy;
use reqwest::{Client, Url};
use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::env;
use std::path::{Path, PathBuf};
use tokio::fs;

const OTAKU_BASE: &str = "https://otakudesu.show";
const SAMEHA_BASE: &str = "https://samehadaku.li";
const KUSO_BASE: &str = "https://kusonime.com";

#[derive(Clone, Serialize, Deserialize)]
struct ServerItem {
    #[serde(rename = "serverName")]
    server_name: String,
    quality: String,
    url: String,
    #[serde(rename = "embedUrl")]
    embed_url: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct EpisodeItem {
    number: f64,
    title: String,
    duration: String,
    synopsis: String,
    thumbnail: String,
    url: String,
    #[serde(rename = "embedUrl")]
    embed_url: String,
    servers: Vec<ServerItem>,
}

#[derive(Clone, Serialize, Deserialize)]
struct EpisodeFile {
    id: String,
    title: String,
    total: usize,
    episodes: Vec<EpisodeItem>,
}

struct Candidate {
    source: &'static str,
    title: String,
    url: String,
}

struct AnimeDetail {
    title: String,
    japanese_title: String,
    poster: String,
    synopsis: String,
    genres: Vec<String>,
    status: String,
    anime_type: String,
    studio: String,
    rating: String,
    episode_links: Vec<(f64, String, String)>,
}

struct KusoDetail {
    title: String,
    anime_type: String,
    rating: String,
    studio: String,
    status: String,
    genres: Vec<String>,
    synopsis: String,
    poster: String,
    episodes: Vec<EpisodeItem>,
}

struct Config {
    source_mode: String,
    target_valid: usize,
    max_pages: usize,
    query_filter: String,
    movies_only: bool,
    max_process: usize,
    force: bool,
    merge: bool,
    web_root: PathBuf,
}

fn parse_config() -> Config {
    let args: Vec<String> = env::args().skip(1).collect();
    let get_arg = |name: &str, def: &str| -> String {
        let prefix = format!("--{}=", name);
        args.iter()
            .find(|a| a.starts_with(&prefix))
            .map(|a| a[prefix.len()..].to_string())
            .unwrap_or_else(|| def.to_string())
    };
    let target_str = get_arg("target", &get_arg("limit", "200"));
    Config {
        source_mode: get_arg("source", "all").to_lowercase(),
        target_valid: target_str.parse().unwrap_or(200),
        max_pages: get_arg("pages", "15").parse().unwrap_or(15),
        query_filter: get_arg("q", ""),
        movies_only: args.iter().any(|a| a == "--movies"),
        max_process: get_arg("max", "9999").parse().unwrap_or(9999),
        force: args.iter().any(|a| a == "--force"),
        merge: !args.iter().any(|a| a == "--no-merge"),
        web_root: PathBuf::from(get_arg("dir", "../public")),
    }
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
        HeaderValue::from_static("text/html,application/xhtml+xml,application/xml;q=0.9,application/json,*/*;q=0.8"),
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

fn slugify(text: &str) -> String {
    let lower = text.to_lowercase();
    let re_sub = Regex::new(r"(?i)\b(subtitle indonesia|sub indo)\b").unwrap();
    let re_non = Regex::new(r"[^a-z0-9]+").unwrap();
    let cleaned = re_sub.replace_all(&lower, "");
    re_non.replace_all(&cleaned, "-").trim_matches('-').to_string()
}

fn decode_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#039;", "'")
        .replace("&#8217;", "’")
        .replace("&rsquo;", "’")
        .replace("&ndash;", "–")
        .trim()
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

fn quality_rank(q: &str) -> i32 {
    match q {
        "1080p FHD" => 1,
        "720p HD" => 2,
        "480p SD" => 3,
        _ => 9,
    }
}

fn sort_servers(mut list: Vec<ServerItem>) -> Vec<ServerItem> {
    list.sort_by_key(|s| {
        let unstable = if s.embed_url.to_lowercase().contains("blogger.com/video.g") {
            1
        } else {
            0
        };
        (unstable, quality_rank(&s.quality))
    });
    list
}

fn to_mega_embed(raw: &str) -> Option<String> {
    let re_m = Regex::new(r"(?i)https?://mega\.nz/(?:file|embed)/([a-zA-Z0-9_-]+#[a-zA-Z0-9_-]+)").unwrap();
    if let Some(c) = re_m.captures(raw) {
        return Some(format!("https://mega.nz/embed/{}", &c[1]));
    }
    let re_l = Regex::new(r"(?i)https?://mega\.nz/#!([a-zA-Z0-9_-]+)!([a-zA-Z0-9_-]+)").unwrap();
    if let Some(c) = re_l.captures(raw) {
        return Some(format!("https://mega.nz/embed/{}#{}", &c[1], &c[2]));
    }
    None
}

fn to_mp4upload_embed(raw: &str) -> Option<String> {
    let re = Regex::new(r"(?i)mp4upload\.com/(?:embed-)?([a-zA-Z0-9]+)(?:\.html)?").unwrap();
    let re_skip = Regex::new(r"(?i)^(embed|player|app|js)$").unwrap();
    if let Some(c) = re.captures(raw) {
        let id = &c[1];
        if !re_skip.is_match(id) {
            return Some(format!("https://www.mp4upload.com/embed-{}.html", id));
        }
    }
    None
}

fn to_playable_mirror(raw: &str) -> Option<String> {
    let re_arch = Regex::new(r"(?i)\.(rar|zip|7z)(\?|$)|-rar\b|-zip\b").unwrap();
    if raw.is_empty() || re_arch.is_match(raw) {
        return None;
    }
    let re_gd1 = Regex::new(r"(?i)drive\.google\.com/(?:file/d/|open\?id=)([a-zA-Z0-9_-]+)").unwrap();
    let re_gd2 = Regex::new(r"(?i)drive\.google\.com/uc\?(?:.*&)?id=([a-zA-Z0-9_-]+)").unwrap();
    if let Some(c) = re_gd1.captures(raw).or_else(|| re_gd2.captures(raw)) {
        return Some(format!("https://drive.google.com/file/d/{}/preview", &c[1]));
    }
    let re_ace = Regex::new(r"(?i)acefile\.co/(?:f|player)/(\d+)").unwrap();
    if let Some(c) = re_ace.captures(raw) {
        return Some(format!("https://acefile.co/player/{}/", &c[1]));
    }
    let re_pd = Regex::new(r"(?i)pixeldrain\.com/(?:u|l)/([a-zA-Z0-9_-]+)").unwrap();
    if let Some(c) = re_pd.captures(raw) {
        return Some(format!("https://pixeldrain.com/u/{}?embed", &c[1]));
    }
    if let Some(m) = to_mega_embed(raw) {
        return Some(m);
    }
    if let Some(m) = to_mp4upload_embed(raw) {
        return Some(m);
    }
    let re_ok = Regex::new(r"(?i)mp4upload\.com/embed|vidhide|filemoon|streamwish|yourupload\.com/embed").unwrap();
    if re_ok.is_match(raw) {
        return Some(raw.to_string());
    }
    None
}

async fn resolve_mega(no_redirect: &Client, href: &str, referer: &str) -> Option<String> {
    let re_m = Regex::new(r"(?i)https?://mega\.nz/(?:file|embed)/[a-zA-Z0-9_-]+#[a-zA-Z0-9_-]+").unwrap();
    let re_l = Regex::new(r"(?i)https?://mega\.nz/#![a-zA-Z0-9_-]+![a-zA-Z0-9_-]+").unwrap();
    let mut current = href.to_string();
    for _ in 0..6 {
        if let Some(d) = to_mega_embed(&current) {
            return Some(d);
        }
        if let Ok(parsed) = Url::parse(&current) {
            for (_, val) in parsed.query_pairs() {
                if let Some(p1) = to_mega_embed(&val) {
                    return Some(p1);
                }
                if let Ok(dec) = B64.decode(val.as_bytes()) {
                    let s = String::from_utf8_lossy(&dec);
                    if let Some(p2) = to_mega_embed(&s) {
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
        let body = resp.text().await.ok()?;
        if let Some(m) = re_m.find(&body).or_else(|| re_l.find(&body)) {
            return to_mega_embed(m.as_str());
        }
        return None;
    }
    None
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

async fn read_existing_ep(path: &Path) -> Option<EpisodeFile> {
    let raw = fs::read_to_string(path).await.ok()?;
    let parsed: EpisodeFile = serde_json::from_str(&raw).ok()?;
    if parsed.episodes.is_empty() {
        None
    } else {
        Some(parsed)
    }
}

fn merge_episodes(existing: Vec<EpisodeItem>, incoming: Vec<EpisodeItem>) -> Vec<EpisodeItem> {
    let mut map: BTreeMap<i64, EpisodeItem> = existing
        .into_iter()
        .map(|ep| ((ep.number * 10.0) as i64, ep))
        .collect();
    for inc in incoming {
        let key = (inc.number * 10.0) as i64;
        if let Some(cur) = map.get_mut(&key) {
            for srv in inc.servers {
                if !srv.embed_url.is_empty()
                    && !cur.servers.iter().any(|s| s.embed_url == srv.embed_url)
                {
                    cur.servers.push(srv);
                }
            }
            cur.servers.sort_by_key(|s| quality_rank(&s.quality));
            if let Some(first) = cur.servers.first() {
                cur.url = first.embed_url.clone();
                cur.embed_url = first.embed_url.clone();
            }
        } else {
            map.insert(key, inc);
        }
    }
    map.into_values().collect()
}

async fn enrich_metadata(
    client: &Client,
    title: &str,
    fallback_poster: &str,
    fallback_synopsis: &str,
) -> (String, String, String, String, u64) {
    let mut poster = fallback_poster.to_string();
    let mut banner = fallback_poster.to_string();
    let mut synopsis = fallback_synopsis.to_string();
    let mut trailer_url = String::new();
    let mut mal_id = 0u64;

    let re_clean = Regex::new(r"(?i)\b(subtitle indonesia|sub indo|bd|batch)\b").unwrap();
    let clean = re_clean.replace_all(title, "").trim().to_string();
    let query = "query($s:String){Media(search:$s,type:ANIME){idMal bannerImage coverImage{extraLarge large} description(asHtml:false) trailer{id site}}}";
    if let Ok(resp) = client
        .post("https://graphql.anilist.co")
        .json(&json!({ "query": query, "variables": { "s": clean } }))
        .timeout(std::time::Duration::from_secs(7))
        .send()
        .await
    {
        if let Ok(val) = resp.json::<Value>().await {
            if let Some(m) = val.pointer("/data/Media") {
                if let Some(id) = m.get("idMal").and_then(|v| v.as_u64()) {
                    mal_id = id;
                }
                if let Some(p) = m
                    .pointer("/coverImage/extraLarge")
                    .or_else(|| m.pointer("/coverImage/large"))
                    .and_then(|v| v.as_str())
                {
                    poster = p.to_string();
                }
                banner = m
                    .get("bannerImage")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| poster.clone());
                if let (Some(site), Some(tid)) = (
                    m.pointer("/trailer/site").and_then(|v| v.as_str()),
                    m.pointer("/trailer/id").and_then(|v| v.as_str()),
                ) {
                    if site.eq_ignore_ascii_case("youtube") {
                        trailer_url = format!("https://www.youtube.com/watch?v={}", tid);
                    }
                }
                if synopsis.len() < 40 {
                    if let Some(desc) = m.get("description").and_then(|v| v.as_str()) {
                        let re_tag = Regex::new(r"<[^>]*>").unwrap();
                        synopsis = re_tag
                            .replace_all(desc, " ")
                            .split_whitespace()
                            .collect::<Vec<_>>()
                            .join(" ");
                    }
                }
            }
        }
    }

    let re_en = Regex::new(r"(?i)^(In a world|Follows|The story|After|When|Set in)").unwrap();
    if re_en.is_match(&synopsis) {
        let t_url = format!(
            "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=id&dt=t&q={}",
            encode_query(&synopsis)
        );
        if let Ok(resp) = client
            .get(&t_url)
            .timeout(std::time::Duration::from_secs(6))
            .send()
            .await
        {
            if let Ok(val) = resp.json::<Value>().await {
                if let Some(arr) = val.get(0).and_then(|v| v.as_array()) {
                    let translated: String = arr
                        .iter()
                        .filter_map(|p| p.get(0).and_then(|s| s.as_str()))
                        .collect();
                    if !translated.is_empty() {
                        synopsis = translated;
                    }
                }
            }
        }
    }
    (poster, banner, synopsis, trailer_url, mal_id)
}

fn extract_otaku_links(html: &str, found: &mut Vec<Candidate>) {
    let doc = Html::parse_document(html);
    let sel = Selector::parse("a[href*=\"/anime/\"]").unwrap();
    let title_sel = Selector::parse(".jdlflm, .entry-title, h2, h3").unwrap();
    let re_valid = Regex::new(r"(?i)/anime/[^/?#]+/?$").unwrap();
    for el in doc.select(&sel) {
        let href = el.value().attr("href").unwrap_or("").split('?').next().unwrap_or("").trim();
        let raw_title = el
            .value()
            .attr("title")
            .map(|s| s.to_string())
            .or_else(|| el.select(&title_sel).next().map(|t| t.text().collect()))
            .unwrap_or_else(|| el.text().collect());
        let title = decode_entities(&raw_title.split_whitespace().collect::<Vec<_>>().join(" "));
        if href.is_empty() || title.len() < 2 {
            continue;
        }
        let full = if href.starts_with("http") {
            href.to_string()
        } else {
            format!("{}{}", OTAKU_BASE, href)
        };
        let lower = full.to_lowercase();
        if lower.contains("/episode/") || lower.contains("/batch/") || !re_valid.is_match(&lower) {
            continue;
        }
        let clean = format!("{}/", full.trim_end_matches('/'));
        if !found.iter().any(|c| c.url == clean) {
            found.push(Candidate {
                source: "otakudesu",
                title,
                url: clean,
            });
        }
    }
}

async fn collect_otaku_candidates(client: &Client, cfg: &Config) -> Vec<Candidate> {
    let mut list = Vec::new();
    let desired = cfg.target_valid * 2;
    if !cfg.query_filter.trim().is_empty() {
        for kw in cfg.query_filter.split(',').map(|s| s.trim()).filter(|s| !s.is_empty()) {
            let url = format!("{}/?s={}&post_type=anime", OTAKU_BASE, encode_query(kw));
            println!("[OTAKU:SEARCH] \"{}\"", kw);
            if let Some(html) = fetch_text(client, &url, OTAKU_BASE).await {
                extract_otaku_links(&html, &mut list);
            }
        }
        return list;
    }
    if cfg.movies_only {
        for kw in [
            "Movie",
            "Jujutsu Kaisen 0",
            "Kimetsu no Yaiba Movie",
            "Kimi no Na wa",
            "Suzume",
            "Tenki no Ko",
            "One Piece Film",
            "Haikyuu Movie",
        ] {
            let url = format!("{}/?s={}&post_type=anime", OTAKU_BASE, encode_query(kw));
            if let Some(html) = fetch_text(client, &url, OTAKU_BASE).await {
                extract_otaku_links(&html, &mut list);
            }
        }
        return list;
    }
    for sec in ["ongoing-anime", "complete-anime"] {
        for page in 1..=cfg.max_pages {
            if list.len() >= desired {
                break;
            }
            let url = if page == 1 {
                format!("{}/{}/", OTAKU_BASE, sec)
            } else {
                format!("{}/{}/page/{}/", OTAKU_BASE, sec, page)
            };
            let before = list.len();
            if let Some(html) = fetch_text(client, &url, OTAKU_BASE).await {
                extract_otaku_links(&html, &mut list);
                println!("[OTAKU:{}] hal {} -> {}", sec, page, list.len());
                if list.len() == before && page > 1 {
                    break;
                }
            } else {
                break;
            }
        }
    }
    if list.len() < desired {
        if let Some(html) = fetch_text(client, &format!("{}/anime-list/", OTAKU_BASE), OTAKU_BASE).await {
            extract_otaku_links(&html, &mut list);
        }
    }
    list
}

async fn scrape_otaku_detail(client: &Client, url: &str, fallback_title: &str) -> Option<AnimeDetail> {
    let html = fetch_text(client, url, OTAKU_BASE).await?;
    let doc = Html::parse_document(&html);
    let h1_sel = Selector::parse(".jdlrx h1").unwrap();
    let img_sel = Selector::parse(".fotoanime img").unwrap();
    let p_sel = Selector::parse(".sinopc p").unwrap();
    let info_sel = Selector::parse(".infozingle p").unwrap();
    let a_sel = Selector::parse("a").unwrap();
    let ep_sel = Selector::parse(".episodelist ul li a[href*=\"/episode/\"]").unwrap();

    let re_sub = Regex::new(r"(?i)\s*Subtitle Indonesia.*$").unwrap();
    let re_ep_suf = Regex::new(r"(?i)\s*\(Episode.*\)$").unwrap();
    let raw_t = doc
        .select(&h1_sel)
        .next()
        .map(|el| el.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "))
        .unwrap_or_else(|| fallback_title.to_string());
    let t1 = re_sub.replace(&raw_t, "");
    let title = decode_entities(&re_ep_suf.replace(&t1, ""));
    let poster = doc
        .select(&img_sel)
        .next()
        .and_then(|el| el.value().attr("src"))
        .unwrap_or("")
        .to_string();
    let syn: String = doc
        .select(&p_sel)
        .map(|p| p.text().collect::<String>().trim().to_string())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let synopsis = if syn.is_empty() {
        format!("Nonton {} Subtitle Indonesia.", title)
    } else {
        syn
    };

    let mut japanese_title = title.clone();
    let mut rating = "8.5".to_string();
    let mut studio = "Unknown Studio".to_string();
    let mut status = "Ongoing".to_string();
    let mut anime_type = "Series".to_string();
    let mut genres = Vec::new();

    for el in doc.select(&info_sel) {
        let text = el.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
        let lower = text.to_lowercase();
        if lower.starts_with("japanese") {
            let v = text.split(':').skip(1).collect::<Vec<_>>().join(":").trim().to_string();
            if !v.is_empty() {
                japanese_title = v;
            }
        } else if lower.starts_with("skor") {
            let v = text.split(':').skip(1).collect::<Vec<_>>().join(":").trim().to_string();
            if v.parse::<f64>().is_ok() {
                rating = v;
            }
        } else if lower.starts_with("tipe") && lower.contains("movie") {
            anime_type = "Movie".to_string();
        } else if lower.starts_with("status") && lower.contains("completed") {
            status = "Completed".to_string();
        } else if lower.starts_with("studio") {
            let v = text.split(':').skip(1).collect::<Vec<_>>().join(":").trim().to_string();
            if !v.is_empty() {
                studio = v;
            }
        } else if lower.starts_with("genre") {
            for a in el.select(&a_sel) {
                let g = a.text().collect::<String>().trim().to_string();
                if !g.is_empty() && !genres.contains(&g) {
                    genres.push(g);
                }
            }
        }
    }
    if genres.is_empty() {
        genres.push("Action".to_string());
    }

    let re_num_t = Regex::new(r"(?i)episode\s*(\d+(?:\.\d+)?)").unwrap();
    let re_num_h = Regex::new(r"(?i)-episode-(\d+(?:\.\d+)?)").unwrap();
    let re_skip = Regex::new(r"(?i)pembatas|dalam-proses").unwrap();
    let mut seen = HashSet::new();
    let mut ep_links = Vec::new();
    for el in doc.select(&ep_sel) {
        let href = el.value().attr("href").unwrap_or("").split('?').next().unwrap_or("").trim();
        if !href.starts_with("http") || re_skip.is_match(href) || !seen.insert(href.to_string()) {
            continue;
        }
        let ep_title = el.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
        let num = re_num_t
            .captures(&ep_title)
            .or_else(|| re_num_h.captures(href))
            .and_then(|c| c[1].parse::<f64>().ok())
            .unwrap_or((ep_links.len() + 1) as f64);
        ep_links.push((num, if ep_title.is_empty() { format!("Episode {}", num) } else { ep_title }, href.to_string()));
    }
    ep_links.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());

    Some(AnimeDetail {
        title,
        japanese_title,
        poster,
        synopsis,
        genres,
        status,
        anime_type,
        studio,
        rating,
        episode_links: ep_links,
    })
}

async fn scrape_otaku_servers(client: &Client, no_redirect: &Client, ep_url: &str) -> Vec<ServerItem> {
    let Some(html) = fetch_text(client, ep_url, OTAKU_BASE).await else {
        return vec![];
    };
    let re_bad = Regex::new(r"(?i)desustream|desudrive|odstream").unwrap();
    let mut servers = Vec::new();
    let mut seen = HashSet::new();

    let (mirrors, megas, actions) = {
        let doc = Html::parse_document(&html);
        let def_sel = Selector::parse("#embed_holder iframe, .responsive-embed-stream iframe, #pembed iframe").unwrap();
        if let Some(el) = doc.select(&def_sel).next() {
            if let Some(src) = el.value().attr("src") {
                if src.starts_with("http") && !re_bad.is_match(src) && seen.insert(src.to_string()) {
                    servers.push(ServerItem {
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
        let re_res = Regex::new(r"(?i)m(1080p|720p|480p|360p)").unwrap();
        let mut ms = Vec::new();
        for ul in doc.select(&ul_sel) {
            let cls = ul.value().attr("class").unwrap_or("");
            let res = re_res
                .captures(cls)
                .map(|c| c[1].to_string())
                .unwrap_or_else(|| "720p".to_string());
            for a in ul.select(&a_sel) {
                let p = a.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
                let dc = a.value().attr("data-content").unwrap_or("").to_string();
                if !dc.is_empty() {
                    ms.push((if p.is_empty() { "Mirror".to_string() } else { p }, res.clone(), dc));
                }
            }
        }

        let dl_sel = Selector::parse(".download ul li").unwrap();
        let s_sel = Selector::parse("strong").unwrap();
        let l_sel = Selector::parse("a").unwrap();
        let re_mkv = Regex::new(r"(?i)mkv").unwrap();
        let re_hd = Regex::new(r"1080|720").unwrap();
        let re_mega = Regex::new(r"(?i)mega").unwrap();
        let mut mgs = Vec::new();
        for li in doc.select(&dl_sel) {
            let label = li.select(&s_sel).next().map(|e| e.text().collect::<String>().trim().to_string()).unwrap_or_default();
            if label.is_empty() || re_mkv.is_match(&label) || !re_hd.is_match(&label) {
                continue;
            }
            for a in li.select(&l_sel) {
                if re_mega.is_match(&a.text().collect::<String>()) {
                    if let Some(h) = a.value().attr("href") {
                        mgs.push((label.clone(), h.trim().to_string()));
                        break;
                    }
                }
            }
        }

        let re_act = Regex::new(r#"(?i)action\s*:\s*["']([a-f0-9]{16,})["']"#).unwrap();
        let mut acts = Vec::new();
        for c in re_act.captures_iter(&html) {
            let a = c[1].to_string();
            if !acts.contains(&a) {
                acts.push(a);
            }
        }
        (ms, mgs, acts)
    };

    if !mirrors.is_empty() {
        let nonce_act = actions.first().cloned().unwrap_or_else(|| "aa1208d27f29ca340c92c66d1926f13f".to_string());
        let player_act = actions.get(1).cloned().unwrap_or_else(|| "2a3505c93b0035d3f455df82bf976b84".to_string());
        let ajax_url = format!("{}/wp-admin/admin-ajax.php", OTAKU_BASE);
        let nonce = client
            .post(&ajax_url)
            .header(REFERER, ep_url)
            .header("X-Requested-With", "XMLHttpRequest")
            .form(&[("action", nonce_act.as_str())])
            .send()
            .await
            .ok();
        let nonce_val = match nonce {
            Some(r) => r.json::<Value>().await.ok().and_then(|v| v.get("data").and_then(|d| d.as_str()).map(|s| s.to_string())).unwrap_or_default(),
            None => String::new(),
        };
        if !nonce_val.is_empty() {
            for (provider, res_label, dc) in mirrors.into_iter().take(12) {
                let Ok(dec) = B64.decode(dc.as_bytes()) else { continue };
                let Ok(mut payload) = serde_json::from_slice::<BTreeMap<String, Value>>(&dec) else { continue };
                payload.insert("nonce".to_string(), json!(nonce_val));
                payload.insert("action".to_string(), json!(player_act));
                let form: Vec<(String, String)> = payload
                    .into_iter()
                    .map(|(k, v)| (k, match v { Value::String(s) => s, o => o.to_string() }))
                    .collect();
                let Ok(pr) = client
                    .post(&ajax_url)
                    .header(REFERER, ep_url)
                    .header("X-Requested-With", "XMLHttpRequest")
                    .form(&form)
                    .send()
                    .await
                else { continue };
                let Ok(pv) = pr.json::<Value>().await else { continue };
                let Some(b64) = pv.get("data").and_then(|d| d.as_str()) else { continue };
                let Ok(bytes) = B64.decode(b64.as_bytes()) else { continue };
                let frag = String::from_utf8_lossy(&bytes);
                let d = Html::parse_fragment(&frag);
                let isel = Selector::parse("iframe").unwrap();
                if let Some(ifr) = d.select(&isel).next() {
                    if let Some(src) = ifr.value().attr("src") {
                        if src.starts_with("http") && !re_bad.is_match(src) && seen.insert(src.to_string()) {
                            servers.push(ServerItem {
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

    for (res_label, href) in megas {
        if let Some(mega) = resolve_mega(no_redirect, &href, ep_url).await {
            if seen.insert(mega.clone()) {
                servers.push(ServerItem {
                    server_name: format!("[Otakudesu] Mega {}", res_label),
                    quality: normalize_quality(&res_label),
                    url: mega.clone(),
                    embed_url: mega,
                });
            }
        }
    }
    sort_servers(servers)
}

fn extract_sameha_links(html: &str, found: &mut Vec<Candidate>) {
    let doc = Html::parse_document(html);
    let sel = Selector::parse("a[href*=\"/anime/\"]").unwrap();
    let title_sel = Selector::parse(".title, .entry-title, h2, h3").unwrap();
    let re_valid = Regex::new(r"(?i)/anime/[^/?#]+/?$").unwrap();
    let blocked = [
        "/ongoing", "/completed", "/movie", "/text-mode", "/genre/", "/season/",
        "/studio/", "/schedule", "/jadwal", "/bookmark", "/batch", "/page/",
    ];
    for el in doc.select(&sel) {
        let href = el.value().attr("href").unwrap_or("").split('?').next().unwrap_or("").trim();
        let raw_title = el
            .value()
            .attr("title")
            .map(|s| s.to_string())
            .or_else(|| el.select(&title_sel).next().map(|t| t.text().collect()))
            .unwrap_or_else(|| el.text().collect());
        let title = decode_entities(&raw_title.split_whitespace().collect::<Vec<_>>().join(" "));
        let lt = title.to_lowercase();
        if href.is_empty() || title.len() < 2 || ["ongoing", "movie", "text mode", "completed", "anime lists"].contains(&lt.as_str()) {
            continue;
        }
        let full = if href.starts_with("http") {
            href.to_string()
        } else {
            format!("{}{}", SAMEHA_BASE, href)
        };
        let lower = full.to_lowercase();
        if blocked.iter().any(|b| lower.contains(b)) || !re_valid.is_match(&lower) {
            continue;
        }
        let clean = format!("{}/", full.trim_end_matches('/'));
        if !found.iter().any(|c| c.url == clean) {
            found.push(Candidate {
                source: "samehadaku",
                title,
                url: clean,
            });
        }
    }
}

async fn collect_sameha_candidates(client: &Client, cfg: &Config) -> Vec<Candidate> {
    let mut list = Vec::new();
    let desired = cfg.target_valid * 2;
    if !cfg.query_filter.trim().is_empty() {
        for kw in cfg.query_filter.split(',').map(|s| s.trim()).filter(|s| !s.is_empty()) {
            let url = format!("{}/?s={}", SAMEHA_BASE, encode_query(kw));
            println!("[SAMEHA:SEARCH] \"{}\"", kw);
            if let Some(html) = fetch_text(client, &url, SAMEHA_BASE).await {
                extract_sameha_links(&html, &mut list);
            }
        }
        return list;
    }
    if cfg.movies_only {
        for page in 1..=cfg.max_pages {
            if list.len() >= desired {
                break;
            }
            let url = if page == 1 {
                format!("{}/anime/?type=Movie", SAMEHA_BASE)
            } else {
                format!("{}/anime/page/{}/?type=Movie", SAMEHA_BASE, page)
            };
            let before = list.len();
            if let Some(html) = fetch_text(client, &url, SAMEHA_BASE).await {
                extract_sameha_links(&html, &mut list);
                if list.len() == before && page > 1 {
                    break;
                }
            } else {
                break;
            }
        }
        return list;
    }
    for order in ["popular", "update"] {
        for page in 1..=cfg.max_pages {
            if list.len() >= desired {
                break;
            }
            let url = if page == 1 {
                format!("{}/anime/?order={}", SAMEHA_BASE, order)
            } else {
                format!("{}/anime/page/{}/?order={}", SAMEHA_BASE, page, order)
            };
            let before = list.len();
            if let Some(html) = fetch_text(client, &url, SAMEHA_BASE).await {
                extract_sameha_links(&html, &mut list);
                println!("[SAMEHA:{}] hal {} -> {}", order, page, list.len());
                if list.len() == before && page > 2 {
                    break;
                }
            } else {
                break;
            }
        }
    }
    list
}

async fn scrape_sameha_detail(client: &Client, url: &str, fallback_title: &str) -> Option<AnimeDetail> {
    let html = fetch_text(client, url, SAMEHA_BASE).await?;
    let doc = Html::parse_document(&html);
    let h1_sel = Selector::parse("h1.entry-title").unwrap();
    let img_sel = Selector::parse(".thumb img, .infoanime img").unwrap();
    let p_sel = Selector::parse(".entry-content-single p, .desc .entry-content p").unwrap();
    let g_sel = Selector::parse(".genre-info a, .spe a[rel=\"tag\"]").unwrap();
    let spe_sel = Selector::parse(".spe span").unwrap();
    let rate_sel = Selector::parse(".ratingValue, [itemprop=\"ratingValue\"]").unwrap();
    let ep_sel = Selector::parse(".lstepsiode ul li a, .eplister ul li a, .episodelist ul li a, .single-info a[href*=\"-episode-\"], article a[href*=\"-episode-\"]").unwrap();

    let re_sub = Regex::new(r"(?i)\s*Subtitle Indonesia.*$").unwrap();
    let page_title = doc
        .select(&h1_sel)
        .next()
        .map(|el| el.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "))
        .unwrap_or_else(|| fallback_title.to_string());
    let title = decode_entities(&re_sub.replace(&page_title, ""));
    let poster = doc
        .select(&img_sel)
        .next()
        .and_then(|el| el.value().attr("src"))
        .unwrap_or("")
        .to_string();
    let syn = doc
        .select(&p_sel)
        .next()
        .map(|el| el.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "))
        .unwrap_or_default();
    let synopsis = if syn.is_empty() {
        format!("Nonton {} Subtitle Indonesia.", title)
    } else {
        syn
    };
    let mut genres = Vec::new();
    for el in doc.select(&g_sel) {
        let g = el.text().collect::<String>().trim().to_string();
        if !g.is_empty() && !genres.contains(&g) {
            genres.push(g);
        }
    }
    if genres.is_empty() {
        genres.push("Action".to_string());
    }
    let mut status = "Ongoing".to_string();
    let mut anime_type = "Series".to_string();
    let mut studio = "Unknown Studio".to_string();
    for el in doc.select(&spe_sel) {
        let t = el.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
        let l = t.to_lowercase();
        if l.contains("status") && l.contains("completed") {
            status = "Completed".to_string();
        }
        if l.contains("type") && l.contains("movie") {
            anime_type = "Movie".to_string();
        }
        if l.contains("studio") {
            let re_st = Regex::new(r"(?i)^studio\s*:?\s*").unwrap();
            let v = re_st.replace(&t, "").trim().to_string();
            if !v.is_empty() {
                studio = v;
            }
        }
    }
    let rate_txt = doc.select(&rate_sel).next().map(|el| el.text().collect::<String>().trim().to_string()).unwrap_or_default();
    let rating = if rate_txt.parse::<f64>().is_ok() {
        rate_txt
    } else {
        "8.5".to_string()
    };

    let re_h = Regex::new(r"(?i)-episode-(\d+(?:\.\d+)?)").unwrap();
    let re_t = Regex::new(r"(?i)episode\s*(\d+(?:\.\d+)?)").unwrap();
    let re_lead = Regex::new(r"^(\d+(?:\.\d+)?)\b").unwrap();
    let mut seen = HashSet::new();
    let mut ep_links = Vec::new();
    for el in doc.select(&ep_sel) {
        let href = el.value().attr("href").unwrap_or("").split('?').next().unwrap_or("").trim();
        if !href.starts_with("http") || href.contains("/anime/") || !seen.insert(href.to_string()) {
            continue;
        }
        let ep_title = el.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
        let num = re_h
            .captures(href)
            .or_else(|| re_t.captures(&ep_title))
            .or_else(|| re_lead.captures(&ep_title))
            .and_then(|c| c[1].parse::<f64>().ok())
            .unwrap_or((ep_links.len() + 1) as f64);
        ep_links.push((num, if ep_title.is_empty() { format!("Episode {}", num) } else { ep_title }, href.to_string()));
    }
    ep_links.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap());

    Some(AnimeDetail {
        title: title.clone(),
        japanese_title: title,
        poster,
        synopsis,
        genres,
        status,
        anime_type,
        studio,
        rating,
        episode_links: ep_links,
    })
}

async fn scrape_sameha_servers(client: &Client, no_redirect: &Client, ep_url: &str) -> Vec<ServerItem> {
    let Some(html) = fetch_text(client, ep_url, SAMEHA_BASE).await else {
        return vec![];
    };
    let mut servers = Vec::new();
    let mut seen = HashSet::new();

    let (ajax_opts, dl_targets) = {
        let doc = Html::parse_document(&html);
        let def_sel = Selector::parse("#player_embed iframe, .player-embed iframe, #pembed iframe").unwrap();
        if let Some(el) = doc.select(&def_sel).next() {
            if let Some(src) = el.value().attr("src") {
                if src.starts_with("http") && seen.insert(src.to_string()) {
                    servers.push(ServerItem {
                        server_name: "[Samehadaku] Server 1 720p".to_string(),
                        quality: "720p HD".to_string(),
                        url: src.to_string(),
                        embed_url: src.to_string(),
                    });
                }
            }
        }
        let mir_sel = Selector::parse("select.mirror option[value]").unwrap();
        let ifr_sel = Selector::parse("iframe").unwrap();
        for opt in doc.select(&mir_sel) {
            let val = opt.value().attr("value").unwrap_or("").trim();
            if val.is_empty() {
                continue;
            }
            let label = opt.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
            if let Ok(dec) = B64.decode(val.as_bytes()) {
                let frag = String::from_utf8_lossy(&dec);
                let d = Html::parse_fragment(&frag);
                if let Some(ifr) = d.select(&ifr_sel).next() {
                    if let Some(src) = ifr.value().attr("src") {
                        if src.starts_with("http") && seen.insert(src.to_string()) {
                            let lbl = format!("{} 720p", if label.is_empty() { "Mirror" } else { &label });
                            servers.push(ServerItem {
                                server_name: format!("[Samehadaku] {}", lbl),
                                quality: normalize_quality(&lbl),
                                url: src.to_string(),
                                embed_url: src.to_string(),
                            });
                        }
                    }
                }
            }
        }

        let opt_sel = Selector::parse(".east_player_option").unwrap();
        let mut opts = Vec::new();
        for opt in doc.select(&opt_sel) {
            let post = opt.value().attr("data-post").unwrap_or("").to_string();
            let nume = opt.value().attr("data-nume").unwrap_or("").to_string();
            let typ = opt.value().attr("data-type").unwrap_or("schtml").to_string();
            let lbl = opt.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
            if !post.is_empty() && !nume.is_empty() {
                opts.push((post, nume, typ, if lbl.is_empty() { "Server".to_string() } else { lbl }));
            }
        }

        let block_sel = Selector::parse(".shad-downloads .soraurlx, .download-eps .soraurlx, .download-box .soraurlx").unwrap();
        let s_sel = Selector::parse("strong").unwrap();
        let a_sel = Selector::parse("a").unwrap();
        let mut dls = Vec::new();
        for block in doc.select(&block_sel) {
            let res_txt = block.select(&s_sel).next().map(|e| e.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ")).unwrap_or_else(|| "720p".to_string());
            for a in block.select(&a_sel) {
                let href = a.value().attr("href").unwrap_or("").trim().to_string();
                let host = a.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
                if href.starts_with("http") {
                    dls.push((href, if host.is_empty() { "Mirror".to_string() } else { host }, res_txt.clone()));
                }
            }
        }
        (opts, dls)
    };

    let ajax_url = format!("{}/wp-admin/admin-ajax.php", SAMEHA_BASE);
    let ifr_sel = Selector::parse("iframe").unwrap();
    for (post, nume, typ, lbl) in ajax_opts {
        if let Ok(resp) = client
            .post(&ajax_url)
            .header(REFERER, ep_url)
            .header("X-Requested-With", "XMLHttpRequest")
            .form(&[("action", "player_ajax"), ("post", &post), ("nume", &nume), ("type", &typ)])
            .send()
            .await
        {
            if let Ok(html_part) = resp.text().await {
                let d = Html::parse_fragment(&html_part);
                if let Some(ifr) = d.select(&ifr_sel).next() {
                    if let Some(src) = ifr.value().attr("src") {
                        if src.starts_with("http") && seen.insert(src.to_string()) {
                            servers.push(ServerItem {
                                server_name: format!("[Samehadaku] {}", lbl),
                                quality: normalize_quality(&lbl),
                                url: src.to_string(),
                                embed_url: src.to_string(),
                            });
                        }
                    }
                }
            }
        }
    }

    let re_mega = Regex::new(r"(?i)mega").unwrap();
    for (href, host, res_txt) in dl_targets {
        let mut playable = to_mp4upload_embed(&href).or_else(|| to_playable_mirror(&href));
        if playable.is_none() && re_mega.is_match(&format!("{}{}", host, href)) {
            playable = resolve_mega(no_redirect, &href, ep_url).await;
        }
        if let Some(p) = playable {
            if seen.insert(p.clone()) {
                let lbl = format!("{} {}", host, res_txt);
                servers.push(ServerItem {
                    server_name: format!("[Samehadaku] {}", lbl),
                    quality: normalize_quality(&lbl),
                    url: p.clone(),
                    embed_url: p,
                });
            }
        }
    }
    sort_servers(servers)
}

async fn expand_tempel(client: &Client, url: &str) -> Vec<String> {
    if !url.to_lowercase().contains("tempel.in/view/") {
        return vec![url.to_string()];
    }
    let Some(html) = fetch_text(client, url, &format!("{}/", KUSO_BASE)).await else {
        return vec![];
    };
    let re = Regex::new(r#"(?i)https?://[^\s"<>']+"#).unwrap();
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for m in re.find_iter(&html) {
        let u = m.as_str().to_string();
        if seen.insert(u.clone()) {
            out.push(u);
        }
    }
    out
}

async fn collect_kuso_candidates(client: &Client, cfg: &Config) -> Vec<Candidate> {
    let mut list = Vec::new();
    let mut seen = HashSet::new();
    let limit = cfg.target_valid * 2;
    let re_bad = Regex::new(r"(?i)/(list-anime|daftar-anime|genre|season|tag)\b").unwrap();

    let parse = |html: &str, list: &mut Vec<Candidate>, seen: &mut HashSet<String>, sel_str: &str| -> usize {
        let doc = Html::parse_document(html);
        let sel = Selector::parse(sel_str).unwrap();
        let mut added = 0;
        for el in doc.select(&sel) {
            let href = el.value().attr("href").unwrap_or("");
            if !href.starts_with(KUSO_BASE) || re_bad.is_match(href) || !seen.insert(href.to_string()) {
                continue;
            }
            let title = decode_entities(
                el.value()
                    .attr("title")
                    .unwrap_or(&el.text().collect::<String>())
                    .trim(),
            );
            if title.len() >= 3 {
                list.push(Candidate {
                    source: "kusonime",
                    title,
                    url: href.to_string(),
                });
                added += 1;
            }
        }
        added
    };

    if !cfg.query_filter.trim().is_empty() {
        let url = format!("{}/?s={}&post_type=post", KUSO_BASE, encode_query(&cfg.query_filter));
        if let Some(html) = fetch_text(client, &url, KUSO_BASE).await {
            parse(&html, &mut list, &mut seen, "h2.episodeye a, .kover .thumb a, article a");
        }
        list.truncate(limit);
        return list;
    }

    for page in 1..=cfg.max_pages.min(10) {
        if list.len() >= limit {
            break;
        }
        let url = if page == 1 {
            format!("{}/", KUSO_BASE)
        } else {
            format!("{}/page/{}/", KUSO_BASE, page)
        };
        if let Some(html) = fetch_text(client, &url, KUSO_BASE).await {
            let added = parse(&html, &mut list, &mut seen, "h2.episodeye a, .kover .thumb a");
            if added == 0 {
                break;
            }
        } else {
            break;
        }
    }
    list.truncate(limit);
    list
}

async fn scrape_kuso_detail(client: &Client, url: &str, fallback_title: &str) -> Option<KusoDetail> {
    let html = fetch_text(client, url, KUSO_BASE).await?;
    let (title, is_movie, rating, studio, genres, synopsis, poster, rows) = {
        let doc = Html::parse_document(&html);
        let h1_sel = Selector::parse("h1.jdlz").unwrap();
        let raw_t = doc
            .select(&h1_sel)
            .next()
            .map(|e| e.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" "))
            .unwrap_or_else(|| fallback_title.to_string());
        let re_s1 = Regex::new(r"(?i)\s*(?:Batch|BD)?\s*Subtitle Indonesia.*$").unwrap();
        let re_s2 = Regex::new(r"(?i)\s*Sub Indo.*$").unwrap();
        let t1 = re_s1.replace(&raw_t, "");
        let title = decode_entities(&re_s2.replace(&t1, ""));

        let img_sel = Selector::parse(".post-thumb img, .thumb img").unwrap();
        let poster = doc.select(&img_sel).next().and_then(|e| e.value().attr("src")).unwrap_or("").to_string();
        let info_sel = Selector::parse(".info").unwrap();
        let info_txt = doc.select(&info_sel).next().map(|e| e.text().collect::<String>()).unwrap_or_default();
        let re_mov = Regex::new(r"(?i)Type\s*:\s*Movie").unwrap();
        let re_mov_t = Regex::new(r"(?i)\bmovie\b").unwrap();
        let is_movie = re_mov.is_match(&info_txt) || re_mov_t.is_match(&title);
        let re_score = Regex::new(r"(?i)Score\s*:\s*([0-9.]+)").unwrap();
        let rating = re_score.captures(&info_txt).map(|c| c[1].to_string()).unwrap_or_else(|| "8.3".to_string());
        let re_prod = Regex::new(r"(?i)Producers\s*:\s*([^\n]+)").unwrap();
        let studio = re_prod
            .captures(&info_txt)
            .and_then(|c| c[1].split(',').next().map(|s| s.trim().to_string()))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "Unknown Studio".to_string());
        let g_sel = Selector::parse(".info a[href*='/genres/']").unwrap();
        let mut genres: Vec<String> = doc
            .select(&g_sel)
            .map(|e| e.text().collect::<String>().trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if genres.is_empty() {
            genres.push("Action".to_string());
        }
        let p_sel = Selector::parse(".lexot > p").unwrap();
        let re_skip_p = Regex::new(r"(?i)Download|Credit|Sinopsis").unwrap();
        let synopsis = doc
            .select(&p_sel)
            .map(|e| e.text().collect::<String>().trim().to_string())
            .find(|s| s.len() > 60 && !re_skip_p.is_match(s))
            .unwrap_or_default();

        let box_sel = Selector::parse(".smokeddl, .smokeddlrh").unwrap();
        let ttl_sel = Selector::parse(".smokettl, .smokettlrh").unwrap();
        let row_sel = Selector::parse(".smokeurl, .smokeurlrh").unwrap();
        let s_sel = Selector::parse("strong").unwrap();
        let a_sel = Selector::parse("a").unwrap();
        let re_batch = Regex::new(r"(?i)\bbatch\b|\.rar|\.zip").unwrap();
        let re_ep = Regex::new(r"(?i)Episode\s*0*(\d+)").unwrap();

        let mut collected = Vec::new();
        for box_el in doc.select(&box_sel) {
            let hdr = box_el.select(&ttl_sel).next().map(|e| e.text().collect::<String>().trim().to_string()).unwrap_or_default();
            if re_batch.is_match(&hdr) {
                continue;
            }
            let ep_num = re_ep.captures(&hdr).and_then(|c| c[1].parse::<f64>().ok()).unwrap_or(1.0);
            let ep_title = if is_movie {
                "Full Movie Subtitle Indonesia".to_string()
            } else {
                format!("{} Episode {}", title, ep_num as u32)
            };
            for row in box_el.select(&row_sel) {
                let res_raw = row.select(&s_sel).next().map(|e| e.text().collect::<String>().trim().to_string()).unwrap_or_default();
                let mut anchors = Vec::new();
                for a in row.select(&a_sel) {
                    let host = a.text().collect::<String>().trim().to_string();
                    let href = a.value().attr("href").unwrap_or("").trim().to_string();
                    if !href.is_empty() {
                        anchors.push((if host.is_empty() { "Mirror".to_string() } else { host }, href));
                    }
                }
                collected.push((ep_num, ep_title.clone(), res_raw, anchors));
            }
        }
        (title, is_movie, rating, studio, genres, synopsis, poster, collected)
    };

    let mut ep_map: BTreeMap<i64, (f64, String, Vec<ServerItem>)> = BTreeMap::new();
    let mut seen = HashSet::new();
    for (ep_num, ep_title, res_raw, anchors) in rows {
        let quality = normalize_quality(&res_raw);
        let res_label = if res_raw.contains("1080") {
            "1080p"
        } else if res_raw.contains("480") || res_raw.contains("360") {
            "480p"
        } else {
            "720p"
        };
        for (host, href) in anchors {
            let expanded = expand_tempel(client, &href).await;
            for raw_target in expanded {
                let Some(embed) = to_playable_mirror(&raw_target) else { continue };
                let key = format!("{}:{}", ep_num as i64, embed);
                if !seen.insert(key) {
                    continue;
                }
                let entry = ep_map
                    .entry((ep_num * 10.0) as i64)
                    .or_insert_with(|| (ep_num, ep_title.clone(), Vec::new()));
                entry.2.push(ServerItem {
                    server_name: format!("[Kusonime] {} {}", host, res_label),
                    quality: quality.clone(),
                    url: embed.clone(),
                    embed_url: embed,
                });
            }
        }
    }

    let episodes: Vec<EpisodeItem> = ep_map
        .into_values()
        .map(|(num, ep_title, srvs)| {
            let sorted = sort_servers(srvs);
            let first = sorted.first().map(|s| s.embed_url.clone()).unwrap_or_default();
            EpisodeItem {
                number: num,
                title: ep_title.clone(),
                duration: if is_movie { "1j 45m" } else { "24m" }.to_string(),
                synopsis: format!("{} — {}", title, ep_title),
                thumbnail: poster.clone(),
                url: first.clone(),
                embed_url: first,
                servers: sorted,
            }
        })
        .filter(|e| !e.servers.is_empty())
        .collect();

    Some(KusoDetail {
        title,
        anime_type: if is_movie { "Movie" } else { "Series" }.to_string(),
        rating,
        studio,
        status: "Completed".to_string(),
        genres,
        synopsis,
        poster,
        episodes,
    })
}

#[tokio::main]
async fn main() {
    let cfg = parse_config();
    let catalog_path = cfg.web_root.join("catalog.json");
    let episodes_dir = cfg.web_root.join("episodes");
    let _ = fs::create_dir_all(&episodes_dir).await;

    let mut catalog_map: BTreeMap<String, Value> = BTreeMap::new();
    if let Ok(raw) = fs::read_to_string(&catalog_path).await {
        if let Ok(arr) = serde_json::from_str::<Vec<Value>>(&raw) {
            for item in arr {
                if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                    catalog_map.insert(id.to_string(), item);
                }
            }
        }
    }

    let client = build_client(true, 15);
    let no_redirect = build_client(false, 9);
    let mut candidates = Vec::new();

    if ["otakudesu", "both", "all"].contains(&cfg.source_mode.as_str()) {
        candidates.extend(collect_otaku_candidates(&client, &cfg).await);
    }
    if ["samehadaku", "both", "all"].contains(&cfg.source_mode.as_str()) {
        candidates.extend(collect_sameha_candidates(&client, &cfg).await);
    }
    if ["kusonime", "all"].contains(&cfg.source_mode.as_str()) {
        candidates.extend(collect_kuso_candidates(&client, &cfg).await);
    }

    println!(
        "Mode: {} | Kandidat: {} | Target: {} (saat ini: {})",
        cfg.source_mode.to_uppercase(),
        candidates.len(),
        cfg.target_valid,
        catalog_map.len()
    );

    let re_movie_title = Regex::new(r"(?i)\bmovie\b|jujutsu kaisen 0").unwrap();
    let mut processed = 0usize;

    for target in candidates {
        if processed >= cfg.max_process {
            break;
        }
        if cfg.query_filter.is_empty() && catalog_map.len() >= cfg.target_valid && !cfg.merge {
            break;
        }
        if !cfg.query_filter.is_empty() && !target.title.to_lowercase().contains(&cfg.query_filter.to_lowercase()) {
            continue;
        }

        let base_id = slugify(&target.title);
        let base_ep_path = episodes_dir.join(format!("{}.json", base_id));
        let existing = read_existing_ep(&base_ep_path).await;
        let tag = format!("[{}]", target.source);
        let already_has = existing
            .as_ref()
            .map(|e| {
                e.episodes.iter().any(|ep| {
                    ep.servers.iter().any(|s| s.server_name.to_lowercase().contains(&tag))
                })
            })
            .unwrap_or(false);

        if !cfg.force && existing.is_some() {
            if !cfg.merge || already_has {
                continue;
            }
            if cfg.query_filter.is_empty() && catalog_map.len() >= cfg.target_valid && !catalog_map.contains_key(&base_id) {
                continue;
            }
        }

        if target.source == "kusonime" {
            let Some(kuso) = scrape_kuso_detail(&client, &target.url, &target.title).await else {
                continue;
            };
            if cfg.movies_only && kuso.anime_type != "Movie" {
                continue;
            }
            let final_id = {
                let s = slugify(&kuso.title);
                if s.is_empty() { base_id } else { s }
            };
            let final_path = episodes_dir.join(format!("{}.json", final_id));
            let final_existing = read_existing_ep(&final_path).await;
            let merged_eps = match (final_existing, cfg.merge && !cfg.force) {
                (Some(ex), true) => merge_episodes(ex.episodes, kuso.episodes),
                _ => kuso.episodes,
            };
            let ep_file = EpisodeFile {
                id: final_id.clone(),
                title: kuso.title.clone(),
                total: merged_eps.len(),
                episodes: merged_eps,
            };
            if let Ok(js) = serde_json::to_string_pretty(&ep_file) {
                let _ = fs::write(&final_path, js).await;
            }
            let prev = catalog_map.get(&final_id).cloned();
            let fb_poster = if !kuso.poster.is_empty() {
                kuso.poster.clone()
            } else {
                prev.as_ref().and_then(|p| p.get("poster").and_then(|v| v.as_str())).unwrap_or("").to_string()
            };
            let fb_syn = if !kuso.synopsis.is_empty() {
                kuso.synopsis.clone()
            } else {
                prev.as_ref().and_then(|p| p.get("synopsis").and_then(|v| v.as_str())).unwrap_or("").to_string()
            };
            let (poster, banner, synopsis, trailer_url, mal_id) =
                enrich_metadata(&client, &kuso.title, &fb_poster, &fb_syn).await;
            let mut obj = json!({
                "id": final_id,
                "title": kuso.title,
                "japaneseTitle": prev.as_ref().and_then(|p| p.get("japaneseTitle").and_then(|v| v.as_str())).unwrap_or(&kuso.title),
                "type": kuso.anime_type,
                "rating": kuso.rating,
                "maturity": "13+",
                "year": prev.as_ref().and_then(|p| p.get("year").and_then(|v| v.as_u64())).unwrap_or(2026),
                "studio": kuso.studio,
                "status": kuso.status,
                "isSigmaOriginal": true,
                "genres": kuso.genres,
                "synopsis": synopsis,
                "banner": banner,
                "poster": poster,
                "totalEpisodes": ep_file.total
            });
            if let Some(m) = obj.as_object_mut() {
                if !trailer_url.is_empty() {
                    m.insert("trailerUrl".to_string(), json!(trailer_url));
                }
                if mal_id > 0 {
                    m.insert("malId".to_string(), json!(mal_id));
                }
            }
            catalog_map.insert(final_id, obj);
            processed += 1;
            println!("[KUSONIME] {} ({} ep) | Total: {}", kuso.title, ep_file.total, catalog_map.len());
        } else {
            let detail = if target.source == "otakudesu" {
                scrape_otaku_detail(&client, &target.url, &target.title).await
            } else {
                scrape_sameha_detail(&client, &target.url, &target.title).await
            };
            let Some(detail) = detail else { continue };
            if detail.episode_links.is_empty() {
                continue;
            }
            let final_id = {
                let s = slugify(&detail.title);
                if s.is_empty() { base_id } else { s }
            };
            let final_path = episodes_dir.join(format!("{}.json", final_id));
            let final_existing = read_existing_ep(&final_path).await;

            println!("[{}] {} ({} ep)", target.source.to_uppercase(), detail.title, detail.episode_links.len());
            let mut scraped_eps = Vec::new();
            for (num, ep_title, ep_url) in detail.episode_links {
                let srvs = if target.source == "otakudesu" {
                    scrape_otaku_servers(&client, &no_redirect, &ep_url).await
                } else {
                    scrape_sameha_servers(&client, &no_redirect, &ep_url).await
                };
                let first = srvs.first().map(|s| s.embed_url.clone()).unwrap_or_default();
                scraped_eps.push(EpisodeItem {
                    number: num,
                    title: ep_title.clone(),
                    duration: if detail.anime_type == "Movie" { "1j 45m" } else { "24m" }.to_string(),
                    synopsis: format!("{} — {}", detail.title, ep_title),
                    thumbnail: detail.poster.clone(),
                    url: first.clone(),
                    embed_url: first,
                    servers: srvs,
                });
            }

            let merged_eps = match (final_existing, cfg.merge && !cfg.force) {
                (Some(ex), true) => merge_episodes(ex.episodes, scraped_eps),
                _ => scraped_eps,
            };
            let ep_file = EpisodeFile {
                id: final_id.clone(),
                title: detail.title.clone(),
                total: merged_eps.len(),
                episodes: merged_eps,
            };
            if let Ok(js) = serde_json::to_string_pretty(&ep_file) {
                let _ = fs::write(&final_path, js).await;
            }
            let prev = catalog_map.get(&final_id).cloned();
            let (poster, banner, synopsis, trailer_url, mal_id) =
                enrich_metadata(&client, &detail.title, &detail.poster, &detail.synopsis).await;
            let final_type = if cfg.movies_only || re_movie_title.is_match(&detail.title) {
                "Movie".to_string()
            } else {
                detail.anime_type
            };
            let mut obj = json!({
                "id": final_id,
                "title": detail.title,
                "japaneseTitle": detail.japanese_title,
                "type": final_type,
                "rating": detail.rating,
                "maturity": "13+",
                "year": 2026,
                "studio": detail.studio,
                "status": detail.status,
                "isSigmaOriginal": true,
                "genres": detail.genres,
                "synopsis": synopsis,
                "banner": banner,
                "poster": poster,
                "totalEpisodes": ep_file.total
            });
            if let Some(m) = obj.as_object_mut() {
                if !trailer_url.is_empty() {
                    m.insert("trailerUrl".to_string(), json!(trailer_url));
                }
                if mal_id > 0 {
                    m.insert("malId".to_string(), json!(mal_id));
                }
            }
            catalog_map.insert(final_id, obj);
            processed += 1;
            println!("  -> Tersimpan! Total catalog: {}/{}", catalog_map.len(), cfg.target_valid);
        }

        let catalog_vec: Vec<Value> = catalog_map.values().cloned().collect();
        if let Ok(js) = serde_json::to_string_pretty(&catalog_vec) {
            let _ = fs::write(&catalog_path, js).await;
        }
    }

    println!("Selesai! Total anime di catalog.json: {}", catalog_map.len());
}
