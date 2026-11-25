const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const source = path.join(root, "node_modules", "dompurify");
const destination = path.join(root, "static", "vendor");
fs.mkdirSync(destination, { recursive: true });
for (const [from, to] of [
  ["dist/purify.min.js", "purify.min.js"],
  ["dist/purify.min.js.map", "purify.min.js.map"],
  ["LICENSE", "DOMPurify-LICENSE"],
]) {
  fs.copyFileSync(path.join(source, from), path.join(destination, to));
}
console.log("Copied DOMPurify browser assets and license to static/vendor.");
