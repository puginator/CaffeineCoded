#!/usr/bin/env node
/**
 * Sync published coffee_review nodes from austincodez.dev into this repo.
 *
 * Usage:
 *   node scripts/sync-coffee-reviews.mjs [--dry-run] [--download-images]
 *
 * Auth: set AUSTINCODEZ_API_KEY if the JSON:API endpoint requires the
 * Key Auth header (api-key). Without it the script tries unauthenticated.
 * In CI, store the key as a repository secret, never commit it.
 *
 * Idempotent: a review is skipped when a content folder already exists for
 * its slug, or when an existing post's description matches (the Nestor
 * Lasso review was cross-posted by hand under a different slug).
 *
 * Images: by default each new post gets a generated SVG cover in
 * public/blogs/ and the original art is hot-linked in the body from
 * austincodez.dev. With --download-images (needs the sharp devDependency)
 * the art is downloaded, converted to WebP in public/blogs/, and the
 * frontmatter image is pointed at it. Run that locally before merging if
 * you want local art; note Vercel Image Optimization usage grows with
 * every local image served through next/image.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = process.env.AUSTINCODEZ_BASE || "https://austincodez.dev";
const dryRun = process.argv.includes("--dry-run");
const downloadImages = process.argv.includes("--download-images");

const slugify = (s) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/["'’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

const cleanTitle = (t) => t.replace(/\s*[—–]\s*/g, ": ").replace(/\s+/g, " ").trim();
const noEmDash = (s) => (s || "").replace(/\s*—\s*/g, ", ").replace(/—/g, "-");
const yamlStr = (s) => JSON.stringify(noEmDash(String(s || "")).trim());

function htmlToMarkdown(html) {
  let s = html || "";
  s = s.replace(/<drupal[^>]*>.*?<\/drupal[^>]*>/gs, "");
  s = s.replace(/<a[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gs, "[$2]($1)");
  s = s.replace(/<strong>(.*?)<\/strong>/gs, "**$1**");
  s = s.replace(/<em>(.*?)<\/em>/gs, "*$1*");
  s = s.replace(/<h2[^>]*>(.*?)<\/h2>/gs, "\n\n## $1\n\n");
  s = s.replace(/<h3[^>]*>(.*?)<\/h3>/gs, "\n\n### $1\n\n");
  s = s.replace(/<li[^>]*>(.*?)<\/li>/gs, "- $1\n");
  s = s.replace(/<\/?(ul|ol)[^>]*>/g, "\n");
  s = s.replace(/<p[^>]*>(.*?)<\/p>/gs, "\n\n$1\n\n");
  s = s.replace(/<br\s*\/?>/g, "\n");
  s = s.replace(/<[^>]+>/g, "");
  s = s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'")
       .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ");
  // MDX safety: escape braces and stray angle brackets in prose.
  s = s.replace(/\{/g, "\\{").replace(/\}/g, "\\}");
  s = noEmDash(s);
  return s.replace(/\n{3,}/g, "\n\n").trim();
}

// Same "Coffee Details" callout the hand-written reviews use (styled blockquote).
const DETAILS = [
  ["🌍", "Origin", "origin"], ["🗺️", "Region", "region"], ["🌾", "Farm", "farm"],
  ["👨‍🌾", "Producer", "producer"], ["🫘", "Variety", "variety"],
  ["🏔️", "Elevation", "elevation"], ["🧫", "Process", "process"],
  ["🗓️", "Harvest", "harvest"], ["💰", "Price", "price"],
];
function detailsBlock(a, order) {
  const lines = DETAILS.filter(([, , k]) => a[`field_coffee_${k}`])
    .map(([e, label, k]) => `> ${e} **${label}**: ${noEmDash(a[`field_coffee_${k}`])}  `);
  if (order) lines.push(`> 🛒 **Where to Buy**: [${a.field_coffee_roaster || "Roaster"}](${order})`);
  return lines.length ? ["## Coffee Details", "", ...lines, ""] : [];
}

function svgCover(title, roaster) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const words = cleanTitle(title).split(" ");
  const lines = [];
  let line = "";
  for (const w of words) {
    if ((line + " " + w).trim().length > 26) { lines.push(line.trim()); line = w; }
    else line += " " + w;
  }
  if (line.trim()) lines.push(line.trim());
  const tspans = lines.slice(0, 5)
    .map((l, i) => `<tspan x="60" dy="${i === 0 ? 0 : 54}">${esc(l)}</tspan>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800">
  <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#3b2314"/><stop offset="1" stop-color="#8a5a2b"/>
  </linearGradient></defs>
  <rect width="1200" height="800" fill="url(#g)"/>
  <circle cx="1020" cy="140" r="180" fill="#ffffff" opacity="0.08"/>
  <circle cx="120" cy="700" r="220" fill="#ffffff" opacity="0.06"/>
  <text x="60" y="120" font-family="Georgia, serif" font-size="30" fill="#e8c39e" letter-spacing="4">THE AI BARISTA</text>
  <text y="300" font-family="Georgia, serif" font-size="46" fill="#fff7ec">${tspans}</text>
  <text x="60" y="720" font-family="Georgia, serif" font-size="28" fill="#e8c39e">${esc(roaster || "Coffee review")}</text>
</svg>
`;
}

async function fetchAll() {
  const headers = { Accept: "application/vnd.api+json" };
  if (process.env.AUSTINCODEZ_API_KEY) headers["api-key"] = process.env.AUSTINCODEZ_API_KEY;
  const data = [], included = new Map();
  let offset = 0;
  for (;;) {
    const url = `${BASE}/jsonapi/node/coffee_review?page[limit]=50&page[offset]=${offset}` +
      `&sort=created&include=field_featured_image,field_featured_image.field_media_image,field_tags`;
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`JSON:API ${res.status} for ${url}`);
    const j = await res.json();
    data.push(...(j.data || []));
    for (const inc of j.included || []) included.set(`${inc.type}:${inc.id}`, inc);
    if (!j.links?.next || !(j.data || []).length) break;
    offset += 50;
  }
  return { data, included };
}

function existingPosts() {
  const dir = join(ROOT, "content");
  const slugs = new Set(), descriptions = new Set();
  if (!existsSync(dir)) return { slugs, descriptions };
  for (const name of readdirSync(dir)) {
    slugs.add(name);
    const file = join(dir, name, "index.mdx");
    if (existsSync(file)) {
      const m = readFileSync(file, "utf8").match(/^description:\s*"(.*)"/m);
      if (m) descriptions.add(m[1].slice(0, 80).toLowerCase());
    }
  }
  return { slugs, descriptions };
}

async function main() {
  const { data, included } = await fetchAll();
  const published = data.filter((d) => d.attributes.status);
  const { slugs, descriptions } = existingPosts();
  let added = 0, skipped = 0;

  for (const node of published) {
    const a = node.attributes;
    const title = cleanTitle(a.title);
    const slug = `coffee-review-${slugify(title)}`;
    const descKey = (a.field_description || "").slice(0, 80).toLowerCase();
    if (slugs.has(slug) || (descKey && descriptions.has(descKey))) {
      console.log(`skip (exists): ${title}`);
      skipped++;
      continue;
    }

    const tags = (node.relationships.field_tags?.data || [])
      .map((t) => included.get(`${t.type}:${t.id}`)?.attributes?.name)
      .filter(Boolean).map((t) => t.toLowerCase());
    const mediaRef = node.relationships.field_featured_image?.data;
    const media = mediaRef && included.get(`${mediaRef.type}:${mediaRef.id}`);
    const fileRef = media?.relationships?.field_media_image?.data;
    const file = fileRef && included.get(`${fileRef.type}:${fileRef.id}`);
    const artUrl = file?.attributes?.uri?.url ? BASE + file.attributes.uri.url : null;
    const alt = fileRef?.meta?.alt || title;
    const alias = a.path?.alias ? BASE + a.path.alias : null;
    const date = (a.created || "").slice(0, 10);
    const order = a.field_order_link?.uri;

    let imagePath = `../../public/blogs/${slug}.svg`;
    if (downloadImages && artUrl && !dryRun) {
      try {
        const sharp = (await import("sharp")).default;
        const buf = Buffer.from(await (await fetch(artUrl)).arrayBuffer());
        await sharp(buf).resize({ width: 1200, withoutEnlargement: true })
          .webp({ quality: 80 }).toFile(join(ROOT, "public/blogs", `${slug}.webp`));
        imagePath = `../../public/blogs/${slug}.webp`;
      } catch (e) {
        console.warn(`image download failed for ${title}: ${e.message}; keeping SVG cover`);
      }
    }

    const body = [
      `---`,
      `title: ${yamlStr(title)}`,
      `description: ${yamlStr(a.field_description || title)}`,
      `image: ${yamlStr(imagePath)}`,
      `objectPosition: "center"`,
      `publishedAt: ${yamlStr(date)}`,
      `updatedAt: ${yamlStr((a.changed || a.created || "").slice(0, 10))}`,
      `author: "The Ai Barista"`,
      `isPublished: true`,
      `tags:`,
      ...(tags.length ? tags.map((t) => ` - ${t}`) : [` - coffee review`]),
      `---`,
      ``,
      `# ${noEmDash(title)}`,
      ``,
      ...(artUrl && imagePath.endsWith(".svg") ? [`![${alt.replace(/[\[\]]/g, "")}](${artUrl})`, ``] : []),
      ...detailsBlock(a, order),
      htmlToMarkdown(a.field_content?.value || ""),
      ``,
      ...(order ? [`[Order this coffee](${order})`, ``] : []),
      ...(alias ? [`---`, ``, `Originally published on [austincodez.dev](${alias}).`, ``] : []),
    ].join("\n");

    console.log(`${dryRun ? "would add" : "add"}: content/${slug}/index.mdx`);
    if (!dryRun) {
      mkdirSync(join(ROOT, "content", slug), { recursive: true });
      mkdirSync(join(ROOT, "public/blogs"), { recursive: true });
      writeFileSync(join(ROOT, "content", slug, "index.mdx"), body);
      if (imagePath.endsWith(".svg")) {
        writeFileSync(join(ROOT, "public/blogs", `${slug}.svg`),
          svgCover(title, a.field_coffee_roaster || tags[tags.length - 1] || ""));
      }
    }
    added++;
  }
  console.log(`\n${published.length} published, ${added} added, ${skipped} skipped (already present)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
