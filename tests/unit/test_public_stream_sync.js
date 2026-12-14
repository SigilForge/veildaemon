// public/stream is a hand-kept copy that Vercel serves; fail when it drifts from stream/.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../..");
const read = (file) => fs.readFileSync(file, "latin1").replace(/\r\n/g, "\n");

test("public/stream matches stream for every mirrored file", () => {
  const base = path.join(root, "public/stream");
  for (const entry of fs.readdirSync(base, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const mirrored = path.join(entry.parentPath, entry.name);
    const source = path.join(root, "stream", path.relative(base, mirrored));
    if (fs.existsSync(source)) assert.equal(read(mirrored), read(source), path.relative(base, mirrored));
  }
});
