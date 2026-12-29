import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { checkIdentity, checkRef, missingAssets, npmPlan, project, tag, tarball, verifyRelease, version, zip } from "./release.mjs";

const sha = "1".repeat(40);
const repo = { full_name: project, private: false, fork: false };
const release = { tag_name: tag, draft: false, prerelease: false };

test("只接受指定仓库、公开包和当前版本", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.equal(pkg.name, "message-edit-paseo");
  assert.equal(tag, "v" + version);
  checkIdentity(pkg);
  for (const patch of [
    { name: "other-plugin" }, { version: version + "-rc.1" }, { private: true },
    { repository: { url: "git+https://github.com/another/repo.git" } },
    { publishConfig: { access: "public", registry: "https://example.org" } },
  ]) assert.throws(() => checkIdentity({ ...pkg, ...patch }));
});

test("PR、普通分支和标签移动后都不能发布", () => {
  const env = { GITHUB_REPOSITORY: project, GITHUB_REF: "refs/tags/" + tag, GITHUB_EVENT_NAME: "release", GITHUB_SHA: sha };
  checkRef(env, sha);
  checkRef({ ...env, GITHUB_EVENT_NAME: "workflow_dispatch" }, sha);
  for (const patch of [
    { GITHUB_EVENT_NAME: "pull_request" }, { GITHUB_EVENT_NAME: "push" },
    { GITHUB_REF: "refs/heads/master" }, { GITHUB_REF: "refs/tags/" + tag + "-rc.1" },
    { GITHUB_REPOSITORY: "other/fork" }, { GITHUB_SHA: "2".repeat(40) },
  ]) assert.throws(() => checkRef({ ...env, ...patch }, sha));
});

test("发布前重新确认公开上游仓库的最新稳定 Release 与原提交", async () => {
  const ref = "/commits/refs/tags/" + tag;
  const records = { "": repo, "/releases/latest": release, [ref]: { sha } };
  const verify = overrides => verifyRelease(sha, path => overrides[path] ?? records[path]);
  assert.equal(await verify({}), release);
  for (const patch of [{ private: true }, { fork: true }, { full_name: "other/project" }]) {
    await assert.rejects(verify({ "": { ...repo, ...patch } }));
  }
  for (const patch of [{ draft: true }, { prerelease: true }, { tag_name: "v9999.0.0" }]) {
    await assert.rejects(verify({ "/releases/latest": { ...release, ...patch } }));
  }
  await assert.rejects(verify({ [ref]: { sha: "2".repeat(40) } }));
});

test("重跑仅补传缺失附件，摘要不一致或上传未完成时拒绝继续", () => {
  const digest = { [tarball]: "sha256:package", [zip]: "sha256:plugin" };
  const assets = Object.keys(digest).map(name => ({ name, digest: digest[name], state: "uploaded" }));
  assert.deepEqual(missingAssets({ assets: [] }, digest), [tarball, zip]);
  assert.deepEqual(missingAssets({ assets: assets.slice(0, 1) }, digest), [zip]);
  assert.deepEqual(missingAssets({ assets }, digest), []);
  for (const asset of assets) {
    assert.throws(() => missingAssets({ assets: [{ ...asset, state: "new" }] }, digest));
    assert.throws(() => missingAssets({ assets: [{ ...asset, digest: "sha256:wrong" }] }, digest));
  }
});

test("区分首次注册和后续发布，不覆盖同版本或回退 latest", () => {
  const integrity = "sha512-expected";
  const versions = { [version]: { dist: { integrity } } };
  assert.equal(npmPlan(null, integrity), "bootstrap");
  assert.equal(npmPlan({ versions: {}, "dist-tags": { latest: "0.9.0" } }, integrity), "publish");
  assert.equal(npmPlan({ versions }, integrity), "published");
  assert.throws(() => npmPlan({ versions }, "sha512-different"));
  for (const latest of [version, "99999.0.0", "1.0.0-rc.1"]) {
    assert.throws(() => npmPlan({ "dist-tags": { latest } }, integrity));
  }
});
