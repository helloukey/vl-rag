import JSZip from "jszip";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

/** Builds test documents in memory so fixtures stay readable in the repo. */

export async function textPdf(pages: { lines?: string[]; table?: string[][] ; blank?: boolean }[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const p of pages) {
    const page = doc.addPage([612, 792]);
    if (p.blank) {
      // Image-only page: draw shapes, no text layer (like a scan).
      page.drawRectangle({ x: 50, y: 400, width: 500, height: 300, color: rgb(0.8, 0.8, 0.8) });
      continue;
    }
    let y = 740;
    for (const line of p.lines ?? []) {
      page.drawText(line, { x: 50, y, size: 11, font });
      y -= 16;
    }
    if (p.table) {
      y -= 10;
      const colX = [50, 230, 380];
      p.table.forEach((row, i) => {
        row.forEach((cell, j) => page.drawText(cell, { x: colX[j]!, y, size: 10, font: i === 0 ? bold : font }));
        y -= 15;
      });
    }
  }
  return Buffer.from(await doc.save());
}

export async function manyPagesPdf(n: number): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < n; i++) doc.addPage([200, 200]).drawText(`Page ${i + 1}`, { x: 20, y: 100, size: 10, font });
  return Buffer.from(await doc.save());
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Minimal valid .docx with a heading, a paragraph and a table. */
export async function docx(heading: string, paragraph: string, table: string[][]): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );
  const cell = (t: string) => `<w:tc><w:p><w:r><w:t>${esc(t)}</w:t></w:r></w:p></w:tc>`;
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${esc(heading)}</w:t></w:r></w:p>
<w:p><w:r><w:t>${esc(paragraph)}</w:t></w:r></w:p>
<w:tbl>${table.map((r) => `<w:tr>${r.map(cell).join("")}</w:tr>`).join("")}</w:tbl>
</w:body></w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

export async function zipNamedPdf(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file("hello.txt", "not a pdf");
  return zip.generateAsync({ type: "nodebuffer" });
}
