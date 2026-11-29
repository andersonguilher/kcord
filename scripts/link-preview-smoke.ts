import assert from "node:assert/strict";
import { isPublicAddress, normalizePreviewUrl, parsePreviewMetadata } from "../server/link-preview.ts";

// Internal and reserved addresses must never be fetched.
for (const address of ["127.0.0.1", "10.0.0.5", "172.20.1.1", "192.168.0.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
  assert.equal(isPublicAddress(address), false, address);
}
for (const address of ["8.8.8.8", "104.21.3.4", "2606:4700::1111"]) assert.equal(isPublicAddress(address), true, address);

for (const url of ["http://localhost/x", "http://127.0.0.1/", "http://[::1]/", "file:///etc/passwd", "http://user:pw@example.com/", "http://example.com:8080/", "http://intranet/"]) {
  assert.equal(normalizePreviewUrl(url), null, url);
}
assert.equal(normalizePreviewUrl("https://aerohub.st/addon/x#top"), "https://aerohub.st/addon/x");

const metadata = parsePreviewMetadata(`<html><head><title>Fallback</title>
  <meta property="og:site_name" content="AeroHub" />
  <meta content="FS Ozone Studio &amp; Co | AeroHub" property="og:title">
  <meta property="og:image" content="/img/cover.jpg"></head>`, "https://aerohub.st/addon/fs-ozone-studio-14a81e");
assert.deepEqual(metadata, { title: "FS Ozone Studio & Co", siteName: "AeroHub", image: "https://aerohub.st/img/cover.jpg" });
assert.equal(parsePreviewMetadata(`<meta property="og:image" content="http://192.168.0.1/a.png">`, "https://example.com/").image, null);

// A page that declares only its site's metadata (og:url is the home page).
const siteWide = (ogUrl: string, extra = `<link rel="preload" as="image" href="/logo.svg"><link rel="preload" as="image" href="https://cdn.example.com/aircraft.png?v=1">`) =>
  `<head><meta property="og:url" content="${ogUrl}"><meta property="og:image" content="/brand/og.png">${extra}</head>`;
const addonPage = "https://www.example.com/addons/global-6000";
const preferred = parsePreviewMetadata(siteWide("https://example.com"), addonPage);
assert.equal(preferred.image, "https://cdn.example.com/aircraft.png?v=1");
assert.equal(preferred.fallbackImage, "https://www.example.com/brand/og.png");
// The declared image stays when the page names itself, when it is the home page,
// when og:url is another host, and when there is no usable preloaded image.
for (const [html, page] of [
  [siteWide(addonPage), addonPage],
  [siteWide("https://example.com/"), "https://example.com/"],
  [siteWide("https://other.test/"), addonPage],
  [siteWide("https://example.com", ""), addonPage],
  [siteWide("https://example.com", `<link rel="preload" as="script" href="/app.js">`), addonPage],
  [siteWide("https://example.com", `<link rel="preload" as="image" href="http://192.168.0.1/a.png">`), addonPage],
]) {
  const result = parsePreviewMetadata(html, page);
  assert.equal(result.image, new URL("/brand/og.png", page).toString(), html);
  assert.equal(result.fallbackImage, undefined, html);
}

console.log("link preview checks passed");
