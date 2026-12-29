import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import ts from "typescript";
import { checkIdentity, name, pluginId, tarball, version, zip } from "./release.mjs";

const read = file => readFileSync(file, "utf8");
const pkg = JSON.parse(read("package.json"));
const manifest = JSON.parse(read("paseo-plugin.json"));
assert.equal(manifest.id, pluginId);
assert.equal(manifest.description, pkg.description);
assert.equal(manifest.requirements.paseo, ">=" + pkg.devDependencies["@getpaseo/plugin"]);
assert.ok(manifest.translations?.["zh-CN"], "Missing Simplified Chinese listing");
assert.ok(!pkg.dependencies && !pkg.optionalDependencies && !pkg.peerDependencies,
  "Runtime dependencies require a separate packaging and lockfile review");

function pack(cwd, options) {
  const result = JSON.parse(execFileSync("npm", ["pack", "--json", "--offline", "--ignore-scripts", ...options],
    { cwd, encoding: "utf8" }));
  // npm 11 返回数组，npm 12 按包名索引。
  const reports = Array.isArray(result) ? result : Object.values(result);
  assert.equal(reports.length, 1);
  const [report] = reports;
  assert.equal(report.name, name);
  assert.equal(report.version, version);
  assert.equal(report.filename, tarball);
  return new Set(report.files.map(file => file.path));
}

const privateData = [
  /\/(?:users|home|tmp)\/|[a-z]:\\+Users\\+|\b(?:127\.0\.0\.1|localhost)\b/i,
  /[\w.+-]+@(?!example\.(?:com|net|org)\b)[\w.-]+\.[a-z]{2,}/i,
  /\b(?:sk-|npm_|gh[pousr]_|github_pat_|Bearer\s+)[\w.-]{16,}/i,
  /\b(?:access_?token|refresh_?token|api_?key|_authToken)["']?\s*[:=]\s*["'][\w.+=/-]{12,}["']/i,
  /eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----/,
];

function translations(value, prefix = "") {
  if (typeof value === "string") {
    assert.ok(value.trim(), "Empty translation: " + prefix);
    return [prefix + ":" + (value.match(/\{\{[^}]+\}\}/g) ?? []).sort().join(",")];
  }
  assert.ok(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length,
    "Invalid translation: " + prefix);
  return Object.entries(value).flatMap(([key, child]) => translations(child, prefix + "." + key)).sort();
}

const packed = pack(".", ["--dry-run"]);
const expected = new Set(["package.json", "paseo-plugin.json", "README.md", "README.en.md",
  "index.client.tsx", "index.server.ts"]);
for (const [locale, listing] of Object.entries({ en: manifest, ...manifest.translations })) {
  assert.ok(listing.name?.trim() && listing.description?.trim() && listing.media?.length, "Incomplete listing: " + locale);
  expected.add(locale === "en" ? "OVERVIEW.md" : "OVERVIEW." + locale + ".md");
  for (const image of listing.media) {
    assert.match(image, /^assets\/[\w.-]+\.png$/);
    expected.add(image);
  }
}

// 以两个入口为根递归跟踪本地导入，不把目录里碰巧存在的其他文件打进发行包。
for (const file of expected) {
  assert.ok(packed.has(file), "Missing package file: " + file);
  assert.equal(realpathSync(file), resolve(file), "Symlink in package: " + file);
  const contents = readFileSync(file);
  assert.ok(contents.length > 0, "Empty package file: " + file);
  if (file.endsWith(".png")) {
    assert.equal(contents.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "Invalid PNG: " + file);
    continue;
  }
  const source = contents.toString("utf8");
  assert.ok(!privateData.some(pattern => pattern.test(source)), "Possible private data in " + file);
  if (/\.tsx?$/.test(file)) {
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!fileName.startsWith(".")) continue;
      const target = posix.join(posix.dirname(file), fileName);
      assert.match(target, /^(?:(?:client|server|shared)\/[\w-]+\.tsx?|client\/locales\/[\w.-]+\.json)$/);
      expected.add(target);
    }
  }
  if (file.endsWith(".md")) {
    if (file.startsWith("OVERVIEW")) {
      assert.ok(!/\b(?:paseo plugin (?:add|install)|npm (?:i|install))\b/i.test(source),
        "Move installation instructions out of " + file);
    } else {
      assert.ok(source.includes("paseo plugin install npm:" + name + "\n"), "Check npm command in " + file);
    }
    for (const [, target] of source.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      if (!target.startsWith("https://")) assert.ok(packed.has(target), "Broken link: " + target);
    }
  }
}
assert.deepEqual(packed, expected, "Unexpected files in npm package");
const locales = new Set([...packed].filter(file => file.startsWith("client/locales/"))
  .map(file => file.replace(/\.(en|zh-CN)\.json$/, "")));
assert.ok(locales.size, "Missing translations");
for (const base of locales) {
  const [en, zh] = ["en", "zh-CN"].map(locale => {
    const file = base + "." + locale + ".json";
    assert.ok(packed.has(file), "Missing translation file: " + file);
    return translations(JSON.parse(read(file)));
  });
  assert.deepEqual(en, zh, "Translation keys or placeholders differ: " + base);
}

if (process.argv.includes("--pack")) {
  const work = mkdtempSync(join(tmpdir(), "message-edit-paseo-"));
  const stage = join(work, "package");
  // 发布副本仅携带运行需要的内容与公开元数据，不发布开发依赖和生命周期脚本。
  const fields = ["name", "version", "type", "description", "repository", "homepage", "bugs", "keywords", "license", "publishConfig"];
  const metadata = Object.fromEntries(fields.map(key => [key, pkg[key]]));
  checkIdentity(metadata);
  for (const file of packed) {
    const target = join(stage, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file === "package.json" ? JSON.stringify(metadata, null, 2) + "\n" : readFileSync(file));
  }
  assert.deepEqual(pack(stage, ["--pack-destination", work]), packed);
  const prefix = join(work, "install");
  execFileSync("npm", ["install", "--prefix", prefix, "--ignore-scripts", "--offline", "--omit=dev",
    "--no-audit", "--no-fund", join(work, tarball)], { stdio: "inherit" });
  const installed = join(prefix, "node_modules", name);
  checkIdentity(JSON.parse(read(join(installed, "package.json"))));
  for (const file of packed) {
    assert.ok(readFileSync(join(installed, file)).equals(readFileSync(join(stage, file))), "Installed file differs: " + file);
  }
  execFileSync("python3", ["scripts/zip.py", installed, join(work, zip)], { input: JSON.stringify([...packed]) });
  mkdirSync("dist", { recursive: true });
  for (const file of [tarball, zip]) copyFileSync(join(work, file), join("dist", file));
}
console.log(`Checked ${name}@${version} (${packed.size} files)`);
