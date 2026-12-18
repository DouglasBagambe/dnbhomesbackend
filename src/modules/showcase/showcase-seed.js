/**
 * Showcase inventory: realistic preview listings with video reels.
 *
 * Runs once after boot when SHOWCASE_SEED matches the data version. Media is staged on a
 * GitHub release, copied into the app's own media storage (R2 in production)
 * under deterministic keys, then listings are upserted by slug. Safe to re-run:
 * existing objects are skipped and records are updated in place.
 *
 * Every clip and photo belongs to exactly one listing. Every record carries
 * the tag "showcase" so the set can be removed with removeShowcase().
 */
const crypto = require("node:crypto");
const data = require("../../../scripts/data/showcase-v3.json");
const env = require("../../config/env");
const logger = require("../../config/logger");
const Property = require("../properties/property.model");
const { createStorage, validateMedia } = require("../media/storage");

const TAG = `showcase:${data.version.replace("showcase-", "")}`;
const SAMPLE_TAGS = ["showcase", "showcase:v2", "showcase:v3", "preview:uganda-showcase"];
const PREVIEW_TAG = "preview:uganda-showcase";
const RELEASES = "https://github.com/DouglasBagambe/dnbhomesbackend/releases/download/";
const DISCLOSURE = "Showcase listing for Homes preview. Property availability and exact details must be confirmed before viewing.";

function objectKey(id, item) {
  const hex = crypto.createHash("sha1").update(`homes-${item.salt || data.version}:${id}`).digest("hex");
  const uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  return `${item.type === "video" ? "videos" : "images"}/2026-12-18/${uuid}.${item.type === "video" ? "mp4" : "jpg"}`;
}

async function exists(url) {
  try {
    const response = await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(10000) });
    return response.ok;
  } catch {
    return false;
  }
}

async function ensureMedia(storage, base, fetchImpl = fetch) {
  const urls = {};
  for (const [id, item] of Object.entries(data.media)) {
    const key = objectKey(id, item);
    const url = `${base}/${key}`;
    if (!(await exists(url))) {
      const response = await fetchImpl(`${RELEASES}${item.release || "showcase-media-v2"}/${item.file}`, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error(`Showcase media download failed: ${item.file} (${response.status})`);
      const buffer = Buffer.from(await response.arrayBuffer());
      const mimetype = item.type === "video" ? "video/mp4" : "image/jpeg";
      validateMedia({ buffer, mimetype, size: buffer.length });
      await storage.put(key, buffer, mimetype);
    }
    urls[id] = { url, type: item.type, alt: item.alt, credit: item.credit };
  }
  return urls;
}

const mediaItem = (m) => ({ url: m.url, type: m.type, alt: m.alt });

function credits(items) {
  const lines = [...new Set(items.map((m) => m.credit))];
  return `Illustrative media; it does not depict this exact listing. Credits (displayed resized/cropped):\n${lines.join("\n")}`;
}

async function seedShowcase({ force = false } = {}) {
  const expected = data.listings.length + data.enrich.length;
  if (!force && (await state().findOne({ _id: "removed" }))) {
    logger.info({ version: data.version }, "showcase removed by an administrator; not reseeding");
    return { skipped: true, removed: true };
  }
  if (!force && (await Property.countDocuments({ tags: TAG })) >= expected) {
    logger.info({ version: data.version }, "showcase already seeded");
    return { skipped: true };
  }
  const storage = createStorage(env);
  const base = (env.mediaDriver === "s3" ? env.s3.publicUrl : env.mediaPublicUrl).replace(/\/$/, "");
  const urls = await ensureMedia(storage, base);
  const owner = await Property.findOne({ tags: PREVIEW_TAG, agent: { $ne: null } }).select("agent agency").lean();
  const now = Date.now();

  let enriched = 0;
  for (const entry of data.enrich) {
    const property = await Property.findOne({ slug: entry.slug, tags: PREVIEW_TAG });
    if (!property) continue;
    // Replace media wholesale so no stock image is shared between listings.
    const items = entry.mediaIds.map((id) => urls[id]);
    const media = items.map(mediaItem);
    const cover = media.find((m) => m.type === "image");
    const description = property.description.split("\n\nIllustrative ")[0];
    const update = { media, cover, description: [description, credits(items), DISCLOSURE].join("\n\n"), tags: [...new Set([...property.tags.filter((t) => !t.startsWith("showcase:")), TAG, "showcase"])] };
    if (entry.coordinates && !property.location?.coordinates?.coordinates?.length) update["location.coordinates"] = entry.coordinates;
    if (owner && !property.agent) Object.assign(update, { agent: owner.agent, agency: owner.agency });
    await Property.updateOne({ _id: property._id }, { $set: update });
    enriched++;
  }

  let upserted = 0;
  for (const [index, listing] of data.listings.entries()) {
    const items = listing.mediaIds.map((id) => urls[id]);
    const media = items.map(mediaItem);
    const cover = media.find((m) => m.type === "image");
    const { paragraphs, mediaIds, daysAgo, verified, ...fields } = listing;
    const record = {
      ...fields,
      description: [...paragraphs, credits(items), DISCLOSURE].join("\n\n"),
      media,
      cover,
      tags: [TAG, "preview", "showcase"],
      status: "published",
      // Showcase homes are never shown as verified: no one has inspected them.
      verificationStatus: "unverified",
      availabilityStatus: "available",
      publishedAt: new Date(now - daysAgo * 86400000 - index * 60000),
      viewCount: 40 + ((index * 97) % 900),
      ...(owner ? { agent: owner.agent, agency: owner.agency } : {}),
    };
    const clash = await Property.exists({ slug: record.slug, tags: { $nin: [TAG, ...SAMPLE_TAGS] } });
    if (clash) continue;
    await Property.updateOne({ slug: record.slug }, { $set: record }, { upsert: true, runValidators: true });
    upserted++;
  }
  // Drop earlier showcase listings that this version no longer contains.
  const slugs = data.listings.map((l) => l.slug);
  const stale = await Property.deleteMany({ slug: { $regex: /^showcase-/, $nin: slugs }, tags: { $in: SAMPLE_TAGS } });
  logger.info({ version: data.version, enriched, upserted, stale: stale.deletedCount, media: Object.keys(urls).length }, "showcase seeded");
  return { enriched, upserted };
}

const state = () => Property.db.collection("showcase_state");

/** Deletes every sample listing (showcase and preview) and stops reseeding. */
async function removeShowcase() {
  const removed = await Property.deleteMany({ tags: { $in: [TAG, ...SAMPLE_TAGS] } });
  await state().updateOne({ _id: "removed" }, { $set: { at: new Date() } }, { upsert: true });
  return { removed: removed.deletedCount };
}

function maybeSeedShowcase() {
  if (process.env.SHOWCASE_SEED !== data.version) return;
  setTimeout(() => {
    const force = process.env.SHOWCASE_SEED_FORCE === "1";
    (force ? state().deleteOne({ _id: "removed" }) : Promise.resolve())
      .then(() => seedShowcase({ force })).catch((error) =>
      logger.error({ errorType: error.name, message: error.message }, "showcase seed failed"),
    );
  }, 2000).unref();
}

module.exports = { seedShowcase, removeShowcase, maybeSeedShowcase, objectKey, TAG };
