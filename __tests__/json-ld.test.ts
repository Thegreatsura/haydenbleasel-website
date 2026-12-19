import { expect, test } from "bun:test";

import { serializeJsonLd } from "../src/lib/json-ld";
import { useDom } from "./support/dom";

useDom();

test("preserves caption text inside a single JSON-LD element", () => {
  const data = {
    items: [{ name: '🎬 </ScRiPt><p>caption</p> <!-- "quotes" & <3' }],
  };
  const json = serializeJsonLd(data);
  expect(json).not.toContain("<");
  document.head.innerHTML = `<script type="application/ld+json">${json}</script>`;
  expect(document.head.children.length).toBe(1);
  expect(document.body.children.length).toBe(0);
  expect(JSON.parse(document.head.textContent ?? "")).toEqual(data);
});
