const { spawnSync } = require("node:child_process");
const { existsSync } = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const check = process.argv.includes("--check");
const python =
  process.env.TRACKER_TEST_PYTHON ||
  [
    path.join(root, ".venv", "Scripts", "python.exe"),
    path.join(root, ".venv", "bin", "python"),
    path.resolve(root, "../.tools/python/python.exe"),
  ].find(existsSync) ||
  "python";

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: "inherit" });
  if (result.error) console.error(result.error.message);
  return result.status ?? 1;
}

const frontend = run(process.execPath, [
  require.resolve("prettier/bin/prettier.cjs"),
  check ? "--check" : "--write",
  "static/*.js",
  "static/*.css",
  "templates/*.html",
  "scripts/*.cjs",
  "tests/*.cjs",
  "package.json",
  "README.md",
]);
const backend = run(python, [
  "-m",
  "ruff",
  "format",
  ...(check ? ["--check", "--quiet"] : []),
  ".",
]);
if (backend)
  console.error(
    "Python format check failed. Run npm run format; if Ruff is missing, install requirements-dev.txt in the selected Python environment.",
  );
process.exitCode = frontend || backend;
