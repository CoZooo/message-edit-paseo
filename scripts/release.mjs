import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const name = "message-edit-paseo";
export const pluginId = "edit-and-resend";
export const project = "CoZooo/message-edit-paseo";
const registry = "https://registry.npmjs.org/";
const listing = `cozooo/${pluginId}`;
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
export const version = pkg.version;
export const tag = `v${version}`;
export const tarball = `${name}-${version}.tgz`;
export const zip = `${pluginId}-${version}.zip`;
const archive = `./dist/${tarball}`;
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function checkIdentity(data) {
  if (!stable.test(version) || data.name !== name || data.version !== version || data.private ||
      data.repository?.url !== `git+https://github.com/${project}.git` ||
      data.publishConfig?.access !== "public" || data.publishConfig.registry !== registry) {
    throw Error("Unexpected package name, version, repository or publication settings.");
  }
}

checkIdentity(pkg);
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
for (const entry of [lock, lock.packages[""]]) {
  if (entry.name !== name || entry.version !== version) throw Error("package-lock.json is out of sync.");
}

function summary(text) {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n\n");
}

export function checkRef(env, head) {
  if (env.GITHUB_REPOSITORY !== project || env.GITHUB_REF !== "refs/tags/" + tag ||
      !["release", "workflow_dispatch"].includes(env.GITHUB_EVENT_NAME) ||
      !/^[a-f0-9]{40}$/.test(head) || env.GITHUB_SHA !== head) {
    throw Error(`Select the published ${tag} tag at its original commit in ${project}.`);
  }
}

function verifyCheckout() {
  checkRef(process.env, execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim());
}

async function json(url, headers, optional = false) {
  const result = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (optional && result.status === 404) return null;
  if (!result.ok) throw Error(`${url} returned HTTP ${result.status}`);
  return result.json();
}

function github(path) {
  return json(`https://api.github.com/repos/${project}${path}`, {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${process.env.GH_TOKEN}`,
  });
}

export async function verifyRelease(sha, read = github) {
  const [repo, release, commit] = await Promise.all([
    read(""), read("/releases/latest"), read("/commits/refs/tags/" + tag),
  ]);
  if (repo.full_name !== project || repo.private || repo.fork ||
      release.tag_name !== tag || release.draft || release.prerelease || commit.sha !== sha) {
    throw Error("Only the latest stable release of the upstream public repository can be published.");
  }
  return release;
}

export function missingAssets(release, digests) {
  return Object.keys(digests).filter(file => {
    const found = release.assets.find(asset => asset.name === file);
    if (!found) return true;
    if (found.state !== "uploaded" || found.digest !== digests[file]) {
      throw Error(`Release asset ${file} differs from the tested build. Refusing to overwrite it.`);
    }
    return false;
  });
}

export function npmPlan(record, integrity) {
  if (!record) return "bootstrap";
  const published = record.versions?.[version];
  if (published) {
    if (published.dist?.integrity !== integrity) throw Error("The published npm version differs from this build.");
    return "published";
  }
  const latest = record["dist-tags"]?.latest;
  if (latest && (!stable.test(latest) || latest.localeCompare(version, "en", { numeric: true }) >= 0)) {
    throw Error("Refusing to move npm latest backwards.");
  }
  return "publish";
}

async function listingStatus() {
  try {
    const item = await json(`https://plugins.paseo.sh/plugins/${listing}.json`, undefined, true);
    if (!item) return summary("Paseo: no listing yet. Registry review is separate from npm publication.");
    if (item.id !== listing || item.artifact?.kind !== "npm" || item.artifact.package !== name ||
        !stable.test(item.artifact.version)) throw Error("Unexpected listing identity or version.");
    summary(`Paseo: ${item.artifact.version}. npm release: ${version}.`);
  } catch (error) {
    console.warn("::warning::Could not check the Paseo listing: " + error.message);
  }
}

function publish(dryRun) {
  execFileSync("npm", ["publish", archive, "--ignore-scripts", "--access", "public", "--registry", registry,
    ...(dryRun ? ["--dry-run"] : [])], { stdio: "inherit" });
}

async function main(command) {
  const env = process.env;
  if (command === "plan") {
    const write = env.PUBLISH === "true";
    if (write) verifyCheckout();
    appendFileSync(env.GITHUB_OUTPUT, `tag=${tag}\npublish=${write}\ntarball=${tarball}\nzip=${zip}\n`);
    return;
  }
  if (command === "status") return listingStatus();
  if (!["preview", "assets", "npm"].includes(command)) throw Error("Expected plan, preview, assets, npm or status.");
  if (command !== "preview") {
    if (env.RELEASE_TAG !== tag) throw Error("Release version changed between jobs.");
    verifyCheckout();
  }
  checkIdentity(JSON.parse(execFileSync("tar", ["-xOf", archive, "package/package.json"])));
  const bytes = readFileSync(archive);
  const digests = Object.fromEntries([tarball, zip].map(file => [
    file, "sha256:" + createHash("sha256").update(readFileSync("dist/" + file)).digest("hex"),
  ]));
  const record = await json(registry + name, undefined, true);
  if (command === "preview") {
    for (const [file, digest] of Object.entries(digests)) summary(`${file} · ${digest}`);
    if (record?.versions?.[version]) return summary("Version already published; checked the local package only.");
    return publish(true);
  }
  const release = await verifyRelease(env.GITHUB_SHA);
  const plan = npmPlan(record, "sha512-" + createHash("sha512").update(bytes).digest("base64"));
  const missing = missingAssets(release, digests);
  if (command === "assets") {
    if (missing.length) {
      execFileSync("gh", ["release", "upload", tag, "--repo", project, ...missing.map(file => "dist/" + file)],
        { stdio: "inherit" });
      if (missingAssets(await github("/releases/" + release.id), digests).length) throw Error("Missing release asset.");
    }
    return summary(`Verified both release assets. Uploaded ${missing.length}.`);
  }
  if (missing.length) throw Error("The release does not contain both tested assets.");
  if (plan === "bootstrap") {
    summary(`First publication: download ${tarball} from this release, run \`npm publish ./${tarball} --ignore-scripts --access public\` locally, then configure Trusted Publishing for ${project} and release.yml.`);
    throw Error("The npm package has not been registered yet.");
  }
  if (plan === "publish") publish(false);
  summary(`${name}@${version}: ${plan === "published" ? "already published with identical contents" : "published"}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv[2]);
