// No DOM, provider credentials or running services required.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as ui from "../dist/whatsapp.js";

for (const entry of ["ChatView", "InboxScreen", "SendScreen", "CampaignScreen", "TemplatesScreen", "TemplateEditor", "TestModePanel", "WhatsAppAccountPanel"]) {
  assert.equal(typeof ui[entry], "function", entry);
}

const html = renderToStaticMarkup(createElement(ui.TemplateBubble, {
  t: { language: "ar", bodyText: "مرحباً {{1}}", buttons: [{ text: "التفاصيل", action: "details" }] },
  name: "نور",
}));
assert.match(html, /نور/);
assert.match(html, /التفاصيل/);
const css = await readFile(new URL("../dist/whatsapp.css", import.meta.url), "utf8");
assert.match(css, /\.wa-wallpaper/);
assert.match(css, /\.bg-wa-panel/);
assert.match(css, /data:image\/svg/);
const js = await readFile(new URL("../dist/whatsapp.js", import.meta.url), "utf8");
assert.doesNotMatch(js, /WHATSAPP_ACCESS_TOKEN|META_APP_SECRET|WHATSAPP_ADMINS/);
console.log("UI exports, template rendering, styles and client boundary passed.");
