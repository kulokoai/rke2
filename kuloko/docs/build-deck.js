// This script constructs an OpenOffice XML (OOXML) presentation deck programmatically.
const zlib = require('zlib');
let content = "<office:document xmlns:office=\"urn:oasis:names:tc:opendocument:xmlns:office:1.0\" " +
    "xmlns:text=\"urn:oasis:names:tc:opendocument:xmlns:text:1.0\" " +
    "xmlns:style=\"urn:oasis:names:tc:opendocument:xmlns:style:1.0\" " +
    "office:mimetype=\"application/vnd.oasis.opendocument.presentation\">";

content += "<office:author>Kuloko AI Foundry Inc.</office:author>";
content += "</office:document>";