use regex::Regex;
use reqwest::Client;
use serde_json::{json, Value};
use std::env;
use std::path::PathBuf;
use tokio::fs;
use tokio::time::{sleep, Duration};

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

fn clean_title(title: &str) -> String {
    let re = Regex::new(r"(?i)\b(subtitle indonesia|sub indo|bd|batch|season \d+|s\d+)\b|\(.*?\)|\[.*?\]").unwrap();
    re.replace_all(title, "").split_whitespace().collect::<Vec<_>>().join(" ")
}

async fn translate_to_id(client: &Client, text: &str) -> Option<String> {
    let url = format!(
        "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=id&dt=t&q={}",
        encode_query(text)
    );
    let resp = client.get(&url).timeout(Duration::from_secs(8)).send().await.ok()?;
    let val = resp.json::<Value>().await.ok()?;
    let arr = val.get(0)?.as_array()?;
    let translated: String = arr
        .iter()
        .filter_map(|p| p.get(0).and_then(|s| s.as_str()))
        .collect();
    if translated.is_empty() { None } else { Some(translated) }
}

async fn fetch_anilist(client: &Client, title: &str) -> Option<Value> {
    let query = "query($s:String){Media(search:$s,type:ANIME){idMal averageScore status episodes bannerImage coverImage{extraLarge large} description(asHtml:false) genres studios(isMain:true){nodes{name}} trailer{id site} title{native}}}";
    let resp = client
        .post("https://graphql.anilist.co")
        .json(&json!({ "query": query, "variables": { "s": title } }))
        .timeout(Duration::from_secs(10))
        .send()
        .await
        .ok()?;
    let val = resp.json::<Value>().await.ok()?;
    val.pointer("/data/Media").cloned()
}

fn is_english_synopsis(s: &str) -> bool {
    let re = Regex::new(r"(?i)^(In a world|Follows|The story|After|When|Set in|A young|In the|Two |Once )|\b(the|and|with|that|his|her|their)\b").unwrap();
    let lower = s.to_lowercase();
    if lower.contains(" yang ") || lower.contains(" dan ") || lower.contains(" adalah ") {
        return false;
    }
    re.is_match(s)
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = env::args().collect();
    let force = args.iter().any(|a| a == "--force");
    let dir_arg = args
        .iter()
        .find(|a| a.starts_with("--dir="))
        .map(|a| a.trim_start_matches("--dir=").to_string())
        .unwrap_or_else(|| "../public".to_string());

    let catalog_path = PathBuf::from(&dir_arg).join("catalog.json");
    let raw = fs::read_to_string(&catalog_path).await.expect("gagal baca catalog.json");
    let mut catalog: Vec<Value> = serde_json::from_str(&raw).expect("catalog.json tidak valid");

    let client = Client::builder()
        .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36")
        .build()
        .unwrap();

    let re_tag = Regex::new(r"<[^>]*>").unwrap();
    let mut updated = 0usize;

    for item in &mut catalog {
        let Some(obj) = item.as_object_mut() else { continue };
        let title = obj.get("title").and_then(|v| v.as_str()).unwrap_or("").to_string();
        if title.is_empty() {
            continue;
        }

        let poster = obj.get("poster").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let banner = obj.get("banner").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let synopsis = obj.get("synopsis").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let has_mal = obj.get("malId").and_then(|v| v.as_u64()).unwrap_or(0) > 0;

        let needs_meta = force
            || poster.is_empty()
            || banner.is_empty()
            || synopsis.len() < 40
            || synopsis.starts_with("Nonton ")
            || is_english_synopsis(&synopsis)
            || !has_mal;

        if !needs_meta {
            continue;
        }

        let search_name = clean_title(&title);
        let Some(m) = fetch_anilist(&client, &search_name).await else {
            sleep(Duration::from_millis(350)).await;
            continue;
        };

        let mut changed = false;

        if let Some(p) = m.pointer("/coverImage/extraLarge").or_else(|| m.pointer("/coverImage/large")).and_then(|v| v.as_str()) {
            if force || poster.is_empty() || !poster.contains("anilist.co") {
                obj.insert("poster".to_string(), json!(p));
                changed = true;
            }
        }

        if let Some(b) = m.get("bannerImage").and_then(|v| v.as_str()) {
            if force || banner.is_empty() || banner == poster || !banner.contains("anilist.co") {
                obj.insert("banner".to_string(), json!(b));
                changed = true;
            }
        }

        if let Some(id_mal) = m.get("idMal").and_then(|v| v.as_u64()) {
            obj.insert("malId".to_string(), json!(id_mal));
            changed = true;
        }

        if let Some(jp) = m.pointer("/title/native").and_then(|v| v.as_str()) {
            if force || obj.get("japaneseTitle").and_then(|v| v.as_str()).unwrap_or("") == title {
                obj.insert("japaneseTitle".to_string(), json!(jp));
                changed = true;
            }
        }

        if let Some(score) = m.get("averageScore").and_then(|v| v.as_u64()) {
            let rating = format!("{:.1}", score as f64 / 10.0);
            obj.insert("rating".to_string(), json!(rating));
            changed = true;
        }

        if let Some(st) = m.pointer("/studios/nodes/0/name").and_then(|v| v.as_str()) {
            if force || obj.get("studio").and_then(|v| v.as_str()).unwrap_or("").to_lowercase().contains("unknown") {
                obj.insert("studio".to_string(), json!(st));
                changed = true;
            }
        }

        if let Some(g_arr) = m.get("genres").and_then(|v| v.as_array()) {
            if !g_arr.is_empty() && (force || obj.get("genres").and_then(|v| v.as_array()).map(|a| a.len() <= 1).unwrap_or(true)) {
                obj.insert("genres".to_string(), Value::Array(g_arr.clone()));
                changed = true;
            }
        }

        if let (Some(site), Some(tid)) = (
            m.pointer("/trailer/site").and_then(|v| v.as_str()),
            m.pointer("/trailer/id").and_then(|v| v.as_str()),
        ) {
            if site.eq_ignore_ascii_case("youtube") {
                obj.insert("trailerUrl".to_string(), json!(format!("https://www.youtube.com/watch?v={}", tid)));
                changed = true;
            }
        }

        if let Some(desc) = m.get("description").and_then(|v| v.as_str()) {
            let clean_desc = re_tag.replace_all(desc, " ").split_whitespace().collect::<Vec<_>>().join(" ");
            if !clean_desc.is_empty() && (force || synopsis.len() < 40 || synopsis.starts_with("Nonton ") || is_english_synopsis(&synopsis)) {
                let final_syn = translate_to_id(&client, &clean_desc).await.unwrap_or(clean_desc);
                obj.insert("synopsis".to_string(), json!(final_syn));
                changed = true;
            }
        }

        if changed {
            updated += 1;
            println!("[OK] {}", title);
        }

        sleep(Duration::from_millis(750)).await;
    }

    if let Ok(json_str) = serde_json::to_string_pretty(&catalog) {
        let _ = fs::write(&catalog_path, json_str).await;
    }

    println!("Selesai! {} judul metadata berhasil diperbarui.", updated);
}
