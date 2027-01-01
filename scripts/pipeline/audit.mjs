import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const catPath = path.join(ROOT, "public/catalog.json");
const epDir = path.join(ROOT, "public/episodes");
const catalog = JSON.parse(fs.readFileSync(catPath, "utf8"));
const files = fs.readdirSync(epDir).filter((f) => f.endsWith(".json"));
const catIds = new Set(catalog.map((x) => x.id));

const issues = {
  missingFiles: [],
  extraFiles: [],
  emptyTitles: [],
  serverless: [],
  invalidUrls: [],
  badEpisodeNumbers: [],
  no1080Titles: [],
  placeholderThumbs: [],
  duplicateThumbs: [],
  emptyThumbs: [],
  sharedUrls: [],
  catalogTotalsMismatch: [],
};

const urlMap = new Map();
const thumbMap = new Map();
let totalEpisodes = 0;
let totalServers = 0;

issues.extraFiles = files
  .map((f) => f.replace(/\.json$/, ""))
  .filter((id) => !catIds.has(id));

for (const item of catalog) {
  const f = path.join(epDir, item.id + ".json");
  if (!fs.existsSync(f)) {
    issues.missingFiles.push(item.id);
    continue;
  }
  const d = JSON.parse(fs.readFileSync(f, "utf8"));
  const eps = Array.isArray(d.episodes) ? d.episodes : [];
  totalEpisodes += eps.length;

  if (eps.length !== Number(item.totalEpisodes)) {
    issues.catalogTotalsMismatch.push({
      id: item.id,
      catalog: item.totalEpisodes,
      file: eps.length,
    });
  }
  if (!eps.length) issues.emptyTitles.push(item.id);

  let has1080 = false;
  for (const e of eps) {
    if (!Number.isFinite(e.number) || e.number < 1) {
      issues.badEpisodeNumbers.push(`${item.id}:${e.number}`);
    }
    if (!Array.isArray(e.servers) || e.servers.length === 0) {
      issues.serverless.push(`${item.id}:${e.number}`);
      continue;
    }
    for (const s of e.servers) {
      totalServers += 1;
      if (/1080p/i.test(String(s.quality || s.label || ""))) has1080 = true;
      const u = String(s.url || s.embedUrl || "").trim();
      if (!/^https?:\/\//i.test(u)) {
        issues.invalidUrls.push({
          id: item.id,
          n: e.number,
          url: u,
          serverName: s.serverName,
        });
      } else {
        if (!urlMap.has(u)) urlMap.set(u, []);
        urlMap
          .get(u)
          .push({
            id: item.id,
            n: e.number,
            serverName: s.serverName,
            quality: s.quality,
          });
      }
    }
    const th = String(e.thumbnail || "").trim();
    if (!th) issues.emptyThumbs.push(`${item.id}:${e.number}`);
    else if (
      /unique-|placeholder|example\.com|dummy|via\.placeholder/i.test(th)
    ) {
      issues.placeholderThumbs.push(`${item.id}:${e.number} ${th}`);
    }
    if (th) {
      if (!thumbMap.has(th)) thumbMap.set(th, []);
      thumbMap.get(th).push(`${item.id}:${e.number}`);
    }
  }
  if (!has1080) issues.no1080Titles.push(item.id);
}

for (const [u, list] of urlMap) {
  if (list.length > 1) issues.sharedUrls.push({ url: u, uses: list });
}
for (const [u, list] of thumbMap) {
  if (list.length > 1) issues.duplicateThumbs.push({ url: u, eps: list });
}
issues.duplicateThumbs.sort((a, b) => b.eps.length - a.eps.length);

const summary = {
  catalog: catalog.length,
  files: files.length,
  episodes: totalEpisodes,
  servers: totalServers,
  missingFiles: issues.missingFiles.length,
  extraFiles: issues.extraFiles.length,
  countMismatch: issues.catalogTotalsMismatch.length,
  emptyTitles: issues.emptyTitles.length,
  serverless: issues.serverless.length,
  invalidUrls: issues.invalidUrls.length,
  badEpisodeNumbers: issues.badEpisodeNumbers.length,
  no1080Titles: issues.no1080Titles.length,
  placeholderThumbs: issues.placeholderThumbs.length,
  duplicateThumbGroups: issues.duplicateThumbs.length,
  duplicateThumbEpisodes: issues.duplicateThumbs.reduce(
    (a, g) => a + g.eps.length,
    0,
  ),
  emptyThumbs: issues.emptyThumbs.length,
  sharedUrlCount: issues.sharedUrls.length,
  sharedUrlOccurrences: issues.sharedUrls.reduce(
    (a, g) => a + g.uses.length,
    0,
  ),
};

if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ summary, issues }, null, 2));
} else {
  console.log(JSON.stringify(summary, null, 2));
  const show = (k, arr, max = 20) => {
    if (arr.length) {
      console.log(`\n--- ${k} (${arr.length}) ---`);
      for (const x of arr.slice(0, max))
        console.log(typeof x === "string" ? x : JSON.stringify(x));
    }
  };
  show("missingFiles", issues.missingFiles);
  show("extraFiles", issues.extraFiles);
  show("countMismatch", issues.catalogTotalsMismatch);
  show("emptyTitles", issues.emptyTitles);
  show("serverless", issues.serverless);
  show("invalidUrls", issues.invalidUrls);
  show("badEpisodeNumbers", issues.badEpisodeNumbers);
  show("no1080Titles", issues.no1080Titles, 100);
  show("placeholderThumbs", issues.placeholderThumbs);
  show("emptyThumbs", issues.emptyThumbs);
  show("duplicateThumbs", issues.duplicateThumbs, 40);
  show("sharedUrls", issues.sharedUrls, 60);
}
