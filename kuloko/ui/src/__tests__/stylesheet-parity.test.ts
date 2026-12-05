/**
 * The Windows client renders the same screens from its own entry
 * (windows-client/app/src/shell/main.tsx), which imports the stylesheets
 * itself. Every stylesheet the web app's root layout imports must be imported
 * there too, or the client shows those screens unstyled — which is what
 * happened when the per-area gap-audit stylesheets were added to the web
 * layout only.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ui = join(__dirname, "..", "..");
const layout = readFileSync(join(ui, "src", "app", "layout.tsx"), "utf8");
const client = readFileSync(join(ui, "..", "windows-client", "app", "src", "shell", "main.tsx"), "utf8");

const styles = (src: string) =>
  Array.from(src.matchAll(/import\s+"(?:\.\.|@)\/styles\/([\w-]+\.css)"/g), (m) => m[1]);

describe("stylesheet parity: web layout vs Windows client", () => {
  it("the client imports every stylesheet the web layout does", () => {
    const web = styles(layout);
    expect(web.length).toBeGreaterThan(5); // positive control: the parser found them
    const missing = web.filter((s) => !styles(client).includes(s));
    expect(missing).toEqual([]);
  });
});
