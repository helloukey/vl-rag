/**
 * Builds eval/fixtures/annual-report.pdf: a fictional 4-page report mixing prose and tables,
 * the "long PDF full of tables" case. Run with: npx tsx eval/build-fixtures.ts
 * (scanned-notice.pdf is an image-only page and is committed as-is.)
 */
import { writeFileSync } from "node:fs";
import { PDFDocument, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";

const out = new URL("./fixtures/annual-report.pdf", import.meta.url);

async function main() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);

  const page = () => doc.addPage([612, 792]);
  const text = (p: PDFPage, s: string, x: number, y: number, size = 11, f: PDFFont = font) =>
    p.drawText(s, { x, y, size, font: f });
  const para = (p: PDFPage, lines: string[], y: number) => {
    for (const l of lines) {
      text(p, l, 60, y);
      y -= 16;
    }
    return y - 8;
  };
  const table = (p: PDFPage, rows: string[][], cols: number[], y: number) => {
    rows.forEach((row, i) => {
      row.forEach((cell, j) => text(p, cell, cols[j]!, y, 10, i === 0 ? bold : font));
      y -= 17;
    });
    return y - 10;
  };

  // Page 1: prose.
  let p = page();
  text(p, "Harbourline Water Company", 60, 720, 20, bold);
  text(p, "Annual Report 2025", 60, 694, 14, bold);
  para(
    p,
    [
      "Harbourline Water Company supplies drinking water and wastewater services to four regions.",
      "In 2025 the company invested in replacing ageing pipes and reducing leakage across its network.",
      "Total revenue grew from 41.0 million EUR in 2024 to 44.3 million EUR in 2025.",
      "Leakage fell to 14.2% of water put into supply, down from 16.8% the year before.",
      "The board approved a dividend of 0.42 EUR per share, payable on 15 April 2026.",
    ],
    650,
  );

  // Page 2: regional table.
  p = page();
  text(p, "Results by region", 60, 720, 14, bold);
  table(
    p,
    [
      ["Region", "2024 Revenue", "2025 Revenue", "Customers", "Leakage"],
      ["North", "12.1 M EUR", "13.0 M EUR", "41,200", "12.9%"],
      ["South", "10.4 M EUR", "11.2 M EUR", "33,950", "15.1%"],
      ["East", "8.9 M EUR", "9.6 M EUR", "21,400", "13.8%"],
      ["West", "9.6 M EUR", "10.5 M EUR", "29,700", "15.0%"],
      ["Total", "41.0 M EUR", "44.3 M EUR", "126,250", "14.2%"],
    ],
    [60, 160, 260, 360, 450],
    690,
  );

  // Page 3: costs table plus prose.
  p = page();
  text(p, "Operating costs", 60, 720, 14, bold);
  let y = table(
    p,
    [
      ["Cost item", "2024", "2025", "Change"],
      ["Energy", "6.8 M EUR", "6.1 M EUR", "-10.3%"],
      ["Staff", "11.5 M EUR", "12.2 M EUR", "+6.1%"],
      ["Chemicals", "2.3 M EUR", "2.4 M EUR", "+4.3%"],
      ["Maintenance", "5.9 M EUR", "7.4 M EUR", "+25.4%"],
      ["Total operating costs", "26.5 M EUR", "28.1 M EUR", "+6.0%"],
    ],
    [60, 230, 330, 430],
    690,
  );
  para(
    p,
    [
      "Energy costs fell because two pumping stations moved to on-site solar power in March 2025.",
      "Maintenance spending rose as the pipe replacement programme reached full speed.",
    ],
    y,
  );

  // Page 4: capital programme.
  p = page();
  text(p, "Capital programme 2026-2028", 60, 720, 14, bold);
  y = table(
    p,
    [
      ["Project", "Budget", "Completion"],
      ["Pipe replacement phase 2", "18.0 M EUR", "Q4 2027"],
      ["Smart meters (all regions)", "7.5 M EUR", "Q2 2026"],
      ["South treatment works upgrade", "11.2 M EUR", "Q1 2028"],
    ],
    [60, 300, 420],
    690,
  );
  para(p, ["The capital programme is funded by retained earnings and a 20 million EUR green bond."], y);

  writeFileSync(out, await doc.save());
  console.log(`wrote ${out.pathname}`);
}

void main();
