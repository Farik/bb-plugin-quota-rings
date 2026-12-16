import test from "node:test";
import assert from "node:assert/strict";
import { canSaveIconMap, draftAfterSave } from "../src/ui/iconMapDraft.ts";

test("typing is a draft: a save is possible only on an explicit click, and never twice at once", () => {
  assert.equal(canSaveIconMap(null, false), false, "the stored value alone is not a save");
  assert.equal(canSaveIconMap("zai = zai", false), true, "an edited draft can be sent");
  assert.equal(canSaveIconMap("zai = zai", true), false, "a second save while the request runs is not started");
  assert.equal(canSaveIconMap("", false), true, "an empty value is a real draft and can be saved");
});

test("a confirmed save shows the stored value but never overwrites text typed after the click", () => {
  assert.equal(draftAfterSave("zai = zai", "zai = zai"), null, "the confirmed value takes over");
  assert.equal(draftAfterSave("zai = zai\ncodex = codex", "zai = zai"), "zai = zai\ncodex = codex", "the newer text is kept");
  assert.equal(draftAfterSave("", ""), null, "an empty value is confirmed like any other");
});
