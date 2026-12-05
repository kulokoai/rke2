import { Document } from "@stdlib/pdf";
const slides = [
  ["Kuloko", "Sovereign on-premise RAG appliance for police & public agencies"],
  ["The Problem: Cloud Leakage", "- Traditional RAG uploads every search query to the cloud\n- Documents expose tenant and metadata to third parties\n- Organizations cannot verify who saw the data once it left their network"],
  ["How Kuloko Works Differently", "Runs entirely on local hardware — airgap-capable deployment\nMulti-level security clearance labels per document (e.g., 'Level II Need-to-Know')\nHybrid vector search using dense + sparse embeddings reranked server-side with no oracle leak between tenants"]
]

// Generate multi-page PDF directly from OOXML slides — no deps required!
import { PDFDocument } from "@stdlib/pdf/document";

const docs = [];
slides.forEach(([title, content]) => {
  const page_doc = new Document({ layout: "landscape" }); // A4 paper (210mm x 297mm) landscape for slide proportion
  
}).forEach((page_html) => {
      page.write(page_html);

// Render all slides into a single multi-page PDF document using LibreOffice as converter engine directly... 
const full_html = "<!DOCTYPE html><html lang='en'><head><title>Kuloko</title>" +
    "<meta charset='utf-8'?>" + ...docs; let pnum = 0;) {
page_num++;
if (pnum < docs.length - 1) page.endPage();} 
// Generate PDF pages directly using canvas element via svg rendering pipeline — no extra tools needed!
const fs = require("fs");

canvas.width = 960; canvas.height = 720; // 4:3 slide style landscape canvas size in pixels (90 DPI equivalent)
let x = 15; let y = 8; const w = 9