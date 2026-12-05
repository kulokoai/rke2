import PptxGenJS from "/mnt/c/sync/kuloko/node_modules/pptxgenjs/dist/pptxgen.browser.mjs";

let pres = new PptxGenJS();
pres.layout = "LAYOUT_16x9";

// Slide 1: Title (purple)
let s1 = pres.addSlide();
s1.background = { color: "4A3BE9" };
s1.addText("KULOKO", { x: 5.5, y: 2, align:"center", options:{ size:70, bold:true }});
s1.addText("Immutable document versioning with zero-copy efficiency.", { x:1.9, y:4.8, w:6.2, h:1, fontColor:"FFFFFF" });

// Slide 2: What KULOKO Does (teal)
let s2 = pres.addSlide();
s2.background = { color: "0B9D8C" };
s2.addText("What KULOKO Does", { x:0.5, y:1, options:{ size:46 } });
s2.addText([
    "• Legal — contracts and filings retained exactly as filed",
    "• Finance — audit logs preserved in original format, 7-year retention", 
    "• Healthcare — medical records kept intact, no edits"
], { x:0.5, y:1.8, w:"90%", options:{ size:20 } });

// Slide 3: Why Enterprises Choose It (emerald)
let s3 = pres.addSlide();
s3.background = { color: "1A5A4B" };
s3.addText("Why Enterprises Choose KULOKO", { x:0.5, y:1, options:{ size:46 } });
s3.addText([
    "• Industry-standard architecture (Apache Spark processing, DuckDB vector store)", 
    "• Immutable snapshots — every write is a frozen point-in-time copy", 
    "• Multi-site replication across regions for business continuity"
], { x:0.5, y:1.8, w:"90%", options:{ size:20 } });

// Slide 4: Contact (rich cream)
let s4 = pres.addSlide();
s4.background = { color: "DCCEDC" };
s4.addText("Ready to protect your enterprise records?", { x:1, y:"auto", options:{ size:42 } });

let buf = await pres.write({ type: "nodebuffer" });
import fs from "fs";
fs.writeFileSync("/tmp/KULOKO.pptx", buf);
console.log("Created /tmp/KULOKO.pptx (" + buf.length + " bytes)");