import test from "node:test";
import assert from "node:assert/strict";
import { MAX_ICON_BYTES, sanitizeSvg, svgDataUrl } from "../src/icons/sanitize.ts";
import { iconStyleOf, iconUrl, iconVariant, isUsableTemplate, parseIconMap, shouldRefresh, ICON_REFRESH_MS } from "../src/icons/source.ts";

const CLEAN = '<svg fill="currentColor" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M2 2h20v20H2z"/></svg>';

test("a clean SVG passes unchanged", () => {
  assert.equal(sanitizeSvg(CLEAN), CLEAN);
  assert.match(svgDataUrl(CLEAN), /^data:image\/svg\+xml;charset=utf-8,/);
});

test("script, foreignObject, iframe — the icon is rejected entirely", () => {
  assert.equal(sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><path d="M0 0"/></svg>'), null);
  assert.equal(sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><b>x</b></foreignObject></svg>'), null);
  assert.equal(sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><iframe src="https://example.com"/></svg>'), null);
});

test("event handlers and external links are cut out", () => {
  const dirty =
    '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0" onclick="alert(2)"/><a href="https://example.com">x</a><image href="https://example.com/a.png"/></svg>';
  const out = sanitizeSvg(dirty);
  assert.ok(out !== null);
  assert.equal(/onclick/i.test(out), false);
  assert.equal(/https:\/\/example\.com/i.test(out), false);
});

test("bypasses: namespace prefix, quotes, SMIL, style — do not pass", () => {
  assert.equal(sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><x:script>alert(1)</x:script></svg>'), null);
  assert.equal(sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><set attributeName="xlink:href" to="https://evil/x"/></svg>'), null);
  assert.equal(sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><style>@import "https://evil/x";</style></svg>'), null);
  const unquoted = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0" fill="red"/><a href=https://evil/x>x</a></svg>');
  assert.ok(unquoted !== null);
  assert.equal(/evil/i.test(unquoted), false, "the unquoted link is cut out");
});

test("a clean SVG is not mangled: text and a fragment url() survive", () => {
  const clean =
    '<svg xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g"/></defs><text> one=1</text><path d="M0 0" fill="url(\'#g\')"/></svg>';
  const out = sanitizeSvg(clean);
  assert.ok(out !== null);
  assert.match(out, /<text> one=1<\/text>/, "the text is not eaten");
  assert.match(out, /url\(#g\)/, "the fragment url() is preserved");
});

test("the limit is in bytes, not characters", () => {
  const heavy = `<svg xmlns="http://www.w3.org/2000/svg"><text>${"x".repeat(80_000)}</text></svg>`;
  assert.equal(sanitizeSvg(heavy), null, "80 KB in 80 000 characters");
});

test("XML and entity declarations are removed, junk is rejected", () => {
  assert.equal(sanitizeSvg(`<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x "y">]>${CLEAN}`), CLEAN);
  assert.equal(sanitizeSvg("<html><svg/></html>"), null, "not an SVG");
  assert.equal(sanitizeSvg(""), null);
  assert.equal(sanitizeSvg(`<svg>${"x".repeat(MAX_ICON_BYTES)}</svg>`), null, "too big");
});

test("javascript: and external url() are cut out", () => {
  const out = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0" fill="url(https://evil/x#a)"/><a href="javascript:alert(1)"/></svg>');
  assert.ok(out !== null);
  assert.equal(/javascript:/i.test(out), false);
  assert.equal(/evil/i.test(out), false);
});

test("the providerId → icon name mapping", () => {
  const map = parseIconMap("claude-code = claudecode\n# comment\ncodex: codex\n\nacp-coda coda\n");
  assert.deepEqual(map, { "claude-code": "claudecode", codex: "codex", "acp-coda": "coda" });
  assert.deepEqual(parseIconMap(undefined), {});
  assert.deepEqual(parseIconMap("junk"), {});
});

test("icon variant: monochrome — no suffix, colored — -color", () => {
  assert.equal(iconVariant("mono-tint"), "");
  assert.equal(iconVariant("mono-plate"), "");
  assert.equal(iconVariant("color"), "-color");
  assert.equal(iconStyleOf("color"), "color");
  assert.equal(iconStyleOf("mono-plate"), "mono-plate");
  assert.equal(iconStyleOf(undefined), "mono-tint");
  assert.equal(iconStyleOf("something"), "mono-tint");
});

test("URL template: {name} is substituted, the variant — as a name suffix or via {variant}", () => {
  assert.equal(iconUrl("https://cdn.example/icons/{name}.svg", "claudecode", "-color"), "https://cdn.example/icons/claudecode-color.svg");
  assert.equal(iconUrl("https://cdn.example/icons/{variant}/{name}.svg", "claudecode", "-color"), "https://cdn.example/icons/-color/claudecode.svg");
  assert.equal(iconUrl("https://cdn.example/icons/{name}.svg", "claude code"), "https://cdn.example/icons/claude%20code.svg");
  assert.equal(isUsableTemplate("https://unpkg.com/@lobehub/icons-static-svg@latest/icons/{name}.svg"), true);
  assert.equal(isUsableTemplate("http://cdn.example/{name}.svg"), false, "https only");
  assert.equal(isUsableTemplate("https://cdn.example/icons.svg"), false, "no {name}");
  assert.equal(isUsableTemplate(undefined), false);
});

test("icons refresh — at most once a day", () => {
  const now = 1_000_000_000;
  assert.equal(shouldRefresh(null, now), true, "never downloaded");
  assert.equal(shouldRefresh(now - 1000, now), false);
  assert.equal(shouldRefresh(now - ICON_REFRESH_MS, now), true);
  assert.equal(shouldRefresh(now - 1000, now, true), true, "forced — when the setting is saved");
});
