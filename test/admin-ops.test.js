const test = require("node:test");
const assert = require("node:assert/strict");
const ops = require("../src/modules/admin/operations.service");

test("expiry bulk actions compute future dates", () => {
  const week = ops.bulkChanges.expire7();
  assert.ok(week.expiresAt > new Date(Date.now() + 6 * 86400000));
  assert.deepEqual(ops.bulkChanges.noexpiry, { expiresAt: null });
});

test("bulk delete is limited to super admins and needs DELETE", async () => {
  const id = "507f1f77bcf86cd799439011";
  await assert.rejects(ops.bulk({ action: "delete", ids: [id], confirmation: "DELETE" }, id, "admin"), /super administrator/);
  await assert.rejects(ops.bulk({ action: "delete", ids: [id] }, id, "super_admin"), /Type DELETE/);
});
