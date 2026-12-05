// Generate the 18 labelled test PNGs used by the image-response chat test
// plan. Uses sharp (already a dep of ui/) so no extra installs are needed.
//
// Usage:
//   node scripts/generate-test-images.cjs <outDir> [--force]
//
// Each PNG is small (~2 KB) and has a giant centered label so the vision
// model produces a distinctive caption.

const path = require("path");
const fs = require("fs");

const outDir = process.argv[2] || "knowledge-repo/test-data/image-uploads/assets";
const force = process.argv.includes("--force");

let sharp;
try {
  sharp = require(path.resolve(__dirname, "..", "ui", "node_modules", "sharp"));
} catch (e) {
  console.error("sharp is not installed. Run `pnpm install` inside ui/ first.");
  process.exit(1);
}

const ITEMS = [
  { name: "01-storefront.png",         label: "Storefront",            sub: "morning light, retail shop",       bg: "#dbeafe" },
  { name: "02-server-rack.png",        label: "Server Rack",           sub: "data center, network hardware",    bg: "#1f2937", fg: "#f8fafc" },
  { name: "03-team-meeting.png",       label: "Team Meeting",          sub: "conference room, group photo",     bg: "#fef3c7" },
  { name: "04-network-diagram.png",    label: "Network Diagram",       sub: "topology, routers, switches",      bg: "#e0f2fe" },
  { name: "05-azure-landing-zone.png", label: "Azure Landing Zone",    sub: "high-level cloud architecture",    bg: "#ede9fe" },
  { name: "06-pipeline-flow.png",      label: "Pipeline Flow",         sub: "CI/CD diagram, blue arrows",       bg: "#dcfce7" },
  { name: "07-bar-chart-q3.png",       label: "Q3 Revenue",            sub: "bar chart, three quarters",        bg: "#fee2e2" },
  { name: "08-line-chart-uptime.png",  label: "Uptime",                sub: "line chart, 99 point 9 percent",   bg: "#cffafe" },
  { name: "09-pie-chart-spend.png",    label: "Spend Breakdown",       sub: "pie chart, categories",            bg: "#fef9c3" },
  { name: "10-logo-square.png",        label: "LOGO",                  sub: "square brand mark",                bg: "#0ea5e9", fg: "#ffffff", w: 320, h: 320 },
  { name: "11-logo-wide.png",          label: "BRANDNAME",             sub: "wide brand mark",                  bg: "#0ea5e9", fg: "#ffffff", w: 720, h: 220 },
  { name: "12-product-a.png",          label: "Product A",             sub: "catalog photo, product family",    bg: "#fde68a" },
  { name: "13-product-b.png",          label: "Product B",             sub: "catalog photo, product family",    bg: "#fbcfe8" },
  { name: "14-product-c.png",          label: "Product C",             sub: "catalog photo, product family",    bg: "#bbf7d0" },
  { name: "15-product-d.png",          label: "Product D",             sub: "catalog photo, product family",    bg: "#c7d2fe" },
  { name: "16-product-e.png",          label: "Product E",             sub: "catalog photo, product family",    bg: "#fca5a5" },
  { name: "17-portrait-exif.png",      label: "Portrait",              sub: "tall aspect ratio, exif test",     bg: "#a5b4fc", w: 480, h: 720 },
  { name: "18-transparent.png",        label: "Transparent",           sub: "alpha background test",            bg: "transparent" }
];

function svgFor(item) {
  const w = item.w || 640;
  const h = item.h || 360;
  const fg = item.fg || "#0f172a";
  const bgRect = item.bg === "transparent"
    ? ""
    : `<rect width="100%" height="100%" fill="${item.bg}"/>`;
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
      ${bgRect}
      <text x="50%" y="42%" text-anchor="middle" font-family="Arial, sans-serif" font-size="48" font-weight="700" fill="${fg}">${escape(item.label)}</text>
      <text x="50%" y="62%" text-anchor="middle" font-family="Arial, sans-serif" font-size="20" fill="${fg}" opacity="0.75">${escape(item.sub)}</text>
    </svg>`
  );
}

function escape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

(async () => {
  fs.mkdirSync(outDir, { recursive: true });
  let created = 0, skipped = 0;
  for (const item of ITEMS) {
    const dest = path.join(outDir, item.name);
    if (!force && fs.existsSync(dest)) {
      skipped += 1;
      continue;
    }
    await sharp(svgFor(item)).png({ compressionLevel: 9 }).toFile(dest);
    created += 1;
  }
  console.log(`created ${created}, skipped ${skipped}, outDir=${outDir}`);
})().catch((err) => {
  console.error(err);
  process.exit(2);
});
