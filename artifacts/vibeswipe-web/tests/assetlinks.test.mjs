import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const assetLinks = JSON.parse(readFileSync(new URL("../public/.well-known/assetlinks.json", import.meta.url), "utf8"));
const viteConfig = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
const worker = readFileSync(new URL("../public/service-worker.js", import.meta.url), "utf8");
const document = readFileSync(new URL("../index.html", import.meta.url), "utf8");

test("Digital Asset Links is valid JSON with a marked fingerprint placeholder", () => {
  assert.equal(Array.isArray(assetLinks), true);
  assert.deepEqual(assetLinks[0].relation, ["delegate_permission/common.handle_all_urls"]);
  assert.equal(assetLinks[0].target.namespace, "android_app");
  assert.equal(assetLinks[0].target.package_name, "PLACEHOLDER_ANDROID_PACKAGE_NAME");
  assert.deepEqual(assetLinks[0].target.sha256_cert_fingerprints, ["PLACEHOLDER_SHA256_FINGERPRINT"]);
  assert.match(viteConfig, /Content-Type', 'application\/json'/);
  assert.match(viteConfig, /TWA_SHA256_CERT_FINGERPRINT/);
  assert.match(viteConfig, /PLACEHOLDER_SHA256_FINGERPRINT/);
  assert.match(worker, /\/\.well-known\//);
});

test("the start page has an inline spinner that retries a failed launch", () => {
  assert.match(document, /class="boot-spinner"/);
  assert.match(document, /id="boot-retry"/);
  assert.match(document, /Retry/);
  assert.match(document, /data-static-shell/);
  assert.match(document, /if \(!appMounted\(\)\) retryLoad\(\)/);
});
