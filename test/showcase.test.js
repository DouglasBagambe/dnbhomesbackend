const test = require("node:test");
const assert = require("node:assert/strict");
const data = require("../scripts/data/showcase-v3.json");
const preview = require("../scripts/data/uganda-preview-properties.json");
const Property = require("../src/modules/properties/property.model");
const { validateProperty } = require("../src/modules/properties/property.validation");
const { objectKey } = require("../src/modules/showcase/showcase-seed");

const keyPattern = /^(images|videos)\/\d{4}-\d{2}-\d{2}\/[a-f0-9-]{36}\.(jpg|png|webp|avif|mp4|webm)$/;

test("showcase media keys are valid, unique storage keys", () => {
  const keys = Object.entries(data.media).map(([id, item]) => objectKey(id, item));
  for (const key of keys) assert.match(key, keyPattern);
  assert.equal(new Set(keys).size, keys.length);
});

test("every showcase listing is a valid, credited, unverified record", () => {
  const slugs = new Set(preview.map((p) => p.slug));
  for (const listing of data.listings) {
    assert.ok(listing.slug.startsWith("showcase-"));
    assert.ok(!slugs.has(listing.slug));
    for (const id of listing.mediaIds) assert.ok(data.media[id], `${listing.slug}: ${id}`);
    const media = listing.mediaIds.map((id) => ({ url: `https://media.example/${id}`, type: data.media[id].type }));
    const record = { ...listing, description: listing.paragraphs.join("\n\n"), media, cover: media.find((m) => m.type === "image"), status: "published" };
    delete record.paragraphs; delete record.mediaIds; delete record.daysAgo; delete record.verified;
    validateProperty(record);
    assert.equal(new Property(record).validateSync(), undefined, listing.slug);
    assert.ok(record.location.coordinates.coordinates.length === 2);
    assert.ok(media.some((m) => m.type === "image"));
  }
  for (const item of Object.values(data.media)) assert.ok(item.credit && item.alt);
});

test("enrichment targets existing preview listings; nearly every home has video", () => {
  const slugs = new Set(preview.map((p) => p.slug));
  for (const entry of data.enrich) assert.ok(slugs.has(entry.slug));
  const all = [...data.enrich, ...data.listings];
  const withVideo = all.filter((l) => l.mediaIds.some((id) => data.media[id].type === "video")).length;
  assert.ok(withVideo / all.length >= 0.9, `only ${withVideo}/${all.length} listings with video`);
  for (const e of data.enrich) assert.ok(e.mediaIds.some((id) => data.media[id].type === "image"), e.slug);
});

test("no photo or clip is shared between two homes", () => {
  const ids = [...data.enrich, ...data.listings].flatMap((l) => l.mediaIds);
  assert.equal(new Set(ids).size, ids.length);
  for (const item of Object.values(data.media)) assert.match(item.release, /^showcase-media-v[23]$/);
});
