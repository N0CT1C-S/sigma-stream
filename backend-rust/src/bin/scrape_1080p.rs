use regex::Regex;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, LOCATION, REFERER, USER_AGENT};
use reqwest::redirect::Policy;
use reqwest::{Client, Url};
use scraper::{Html, Selector};
use std::collections::HashSet;
use std::env;
use std::sync::Arc;
use tokio::sync::Semaphore;

const DEFAULT_URLS: &[&str] = &[
    "https://samehadaku.li/juuou-mujin-dandivine-episode-12-subtitle-indonesia/",
    "https://samehadaku.li/chitose-kun-wa-ramune-bin-no-naka-part-2-episode-11-subtitle-indonesia/",
    "https://otakudesu.show/episode/chyf-episode-12-sub-indo/",
    "https://otakudesu.show/episode/wpoiec-episode-1100-sub-indo/",
];

struct Server {
    server_name: String,
    url: String,
}

fn default_headers() -> HeaderMap {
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
    headers.insert(
        ACCEPT_LANGUAGE,
        HeaderValue::from_static("id-ID,id;q=0.9,en;q=0.8"),
    );
    headers
}

fn build_client(follow_redirects: bool) -> Client {
    let mut builder = Client::builder()
        .default_headers(default_headers())
        .timeout(std::time::Duration::from_secs(15));
    if !follow_redirects {
        builder = builder.redirect(Policy::none());
    }
    builder.build().unwrap()
}

fn to_mega_embed_url(raw: &str) -> Option<String> {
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

fn to_mp4upload_embed_url(raw: &str) -> Option<String> {
    let re = Regex::new(r"(?i)mp4upload\.com/(?:embed-)?([a-zA-Z0-9]+)(?:\.html)?").unwrap();
    let re_skip = Regex::new(r"(?i)^(embed|player|app|js)$").unwrap();
    if let Some(cap) = re.captures(raw) {
        let id = &cap[1];
        if !re_skip.is_match(id) {
            return Some(format!("https://www.mp4upload.com/embed-{}.html", id));
        }
    }
    None
}

fn to_playable_mirror_url(raw: &str) -> Option<String> {
    let re_arch = Regex::new(r"(?i)\.(rar|zip|7z)(\?|$)").unwrap();
    if raw.is_empty() || re_arch.is_match(raw) {
        return None;
    }
    let re_gd1 = Regex::new(r"(?i)drive\.google\.com/(?:file/d/|open\?id=)([a-zA-Z0-9_-]+)").unwrap();
    let re_gd2 = Regex::new(r"(?i)drive\.google\.com/uc\?(?:.*&)?id=([a-zA-Z0-9_-]+)").unwrap();
    if let Some(cap) = re_gd1.captures(raw).or_else(|| re_gd2.captures(raw)) {
        return Some(format!("https://drive.google.com/file/d/{}/preview", &cap[1]));
    }
    let re_ace = Regex::new(r"(?i)acefile\.co/(?:f|player)/(\d+)").unwrap();
    if let Some(cap) = re_ace.captures(raw) {
        return Some(format!("https://acefile.co/player/{}/", &cap[1]));
    }
    let re_pd = Regex::new(r"(?i)pixeldrain\.com/(?:u|l)/([a-zA-Z0-9_-]+)").unwrap();
    if let Some(cap) = re_pd.captures(raw) {
        return Some(format!("https://pixeldrain.com/u/{}?embed", &cap[1]));
    }
    if let Some(m) = to_mega_embed_url(raw) {
        return Some(m);
    }
    if let Some(m) = to_mp4upload_embed_url(raw) {
        return Some(m);
    }
    let re_ok = Regex::new(r"mp4upload\.com/embed|vidhide|filemoon|streamwish|yourupload\.com/embed").unwrap();
    if re_ok.is_match(raw) {
        return Some(raw.to_string());
    }
    None
}

async fn resolve_mega_link(no_redirect: &Client, href: &str, referer: &str) -> Option<String> {
    let mut current = href.to_string();
    let re_m = Regex::new(r"(?i)https?://mega\.nz/(?:file|embed)/[a-zA-Z0-9_-]+#[a-zA-Z0-9_-]+").unwrap();
    let re_l = Regex::new(r"(?i)https?://mega\.nz/#![a-zA-Z0-9_-]+![a-zA-Z0-9_-]+").unwrap();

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
            let next = Url::parse(&current).ok()?.join(loc).ok()?;
            current = next.to_string();
            continue;
        }
        if !status.is_success() {
            return None;
        }
        let body = resp.text().await.ok()?;
        if let Some(m) = re_m.find(&body).or_else(|| re_l.find(&body)) {
            return to_mega_embed_url(m.as_str());
        }
        return None;
    }
    None
}

async fn extract_sameha_1080(no_redirect: &Client, url: &str, html: &str) -> Vec<Server> {
    let links: Vec<(String, String, String)> = {
        let doc = Html::parse_document(html);
        let block_sel = Selector::parse(".shad-downloads .soraurlx, .download-eps .soraurlx, .download-box .soraurlx").unwrap();
        let strong_sel = Selector::parse("strong").unwrap();
        let a_sel = Selector::parse("a").unwrap();
        let mut out = Vec::new();
        for block in doc.select(&block_sel) {
            let res_txt = block
                .select(&strong_sel)
                .next()
                .map(|el| el.text().collect::<String>().trim().to_string())
                .unwrap_or_default();
            if !res_txt.contains("1080") {
                continue;
            }
            for a in block.select(&a_sel) {
                let href = a.value().attr("href").unwrap_or("").trim().to_string();
                let host = a.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
                if href.starts_with("http") {
                    out.push((href, host, res_txt.clone()));
                }
            }
        }
        out
    };

    let re_mega = Regex::new(r"(?i)mega").unwrap();
    let mut servers = Vec::new();
    let mut seen = HashSet::new();
    for (href, host, res_txt) in links {
        let mut playable = to_mp4upload_embed_url(&href).or_else(|| to_playable_mirror_url(&href));
        if playable.is_none() && re_mega.is_match(&format!("{}{}", host, href)) {
            playable = resolve_mega_link(no_redirect, &href, url).await;
        }
        if let Some(p) = playable {
            if seen.insert(p.clone()) {
                let label = if host.is_empty() { "Mirror" } else { &host };
                servers.push(Server {
                    server_name: format!("[Samehadaku] {} {}", label, res_txt).trim().to_string(),
                    url: p,
                });
            }
        }
    }
    servers
}

async fn extract_otaku_1080(no_redirect: &Client, url: &str, html: &str) -> Vec<Server> {
    let links: Vec<(String, String)> = {
        let doc = Html::parse_document(html);
        let li_sel = Selector::parse(".download ul li").unwrap();
        let strong_sel = Selector::parse("strong").unwrap();
        let a_sel = Selector::parse("a").unwrap();
        let mut out = Vec::new();
        for li in doc.select(&li_sel) {
            let res_txt = li
                .select(&strong_sel)
                .next()
                .map(|el| el.text().collect::<String>().trim().to_string())
                .unwrap_or_default();
            if !res_txt.contains("1080") {
                continue;
            }
            for a in li.select(&a_sel) {
                let href = a.value().attr("href").unwrap_or("").trim().to_string();
                let host = a.text().collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ");
                if href.starts_with("http") {
                    out.push((href, host));
                }
            }
        }
        out
    };

    let re_mega = Regex::new(r"(?i)mega").unwrap();
    let mut servers = Vec::new();
    let mut seen = HashSet::new();
    for (href, host) in links {
        let mut playable = if href.contains("mega.nz") {
            to_mega_embed_url(&href)
        } else {
            to_playable_mirror_url(&href)
        };
        if playable.is_none() && re_mega.is_match(&format!("{}{}", host, href)) {
            playable = resolve_mega_link(no_redirect, &href, url).await;
        }
        if let Some(p) = playable {
            if seen.insert(p.clone()) {
                let label = if host.is_empty() { "Mega" } else { &host };
                servers.push(Server {
                    server_name: format!("[Otakudesu] {} 1080p", label),
                    url: p,
                });
            }
        }
    }
    servers
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let urls: Vec<String> = if args.is_empty() {
        DEFAULT_URLS.iter().map(|s| s.to_string()).collect()
    } else {
        args
    };

    let client = build_client(true);
    let no_redirect = build_client(false);
    let sem = Arc::new(Semaphore::new(4));
    let mut handles = Vec::new();

    for url in urls {
        let client = client.clone();
        let no_redirect = no_redirect.clone();
        let sem = sem.clone();
        handles.push(tokio::spawn(async move {
            let _permit = sem.acquire().await.unwrap();
            let html = match client.get(&url).send().await {
                Ok(r) if r.status().is_success() => r.text().await.unwrap_or_default(),
                Ok(r) => {
                    println!("=== {}\n  ERROR: HTTP {}", url, r.status());
                    return;
                }
                Err(e) => {
                    println!("=== {}\n  ERROR: {}", url, e);
                    return;
                }
            };
            let mut merged = Vec::new();
            let mut seen = HashSet::new();
            for s in extract_sameha_1080(&no_redirect, &url, &html)
                .await
                .into_iter()
                .chain(extract_otaku_1080(&no_redirect, &url, &html).await)
            {
                if seen.insert(s.url.clone()) {
                    merged.push(s);
                }
            }
            println!("=== {}", url);
            if merged.is_empty() {
                println!("  Tidak ada resolusi 1080p.");
            } else {
                for s in merged {
                    println!("  1080p -> {}", s.server_name);
                    println!("    url : {}", s.url);
                }
            }
        }));
    }

    for h in handles {
        let _ = h.await;
    }
}
