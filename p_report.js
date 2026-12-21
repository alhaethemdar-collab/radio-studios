// ===== التقارير: Excel (xlsx) + صفحة رسمية للطباعة / PDF =====
'use strict';

// ---------- ZIP بسيط (بدون ضغط) ----------
const CRC_T = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(b) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < b.length; i++) c = CRC_T[(c ^ b[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function zip(files) {             // files: [{name, data: string}]
  const enc = new TextEncoder();
  const parts = [], central = [];
  let off = 0;
  const u16 = (v) => [v & 255, (v >>> 8) & 255];
  const u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
  for (const f of files) {
    const name = enc.encode(f.name), data = enc.encode(f.data), crc = crc32(data);
    const head = [...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)];
    parts.push(new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...head]), name, data);
    central.push(new Uint8Array([0x50, 0x4b, 0x01, 0x02, ...u16(20), ...head, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off)]), name);
    off += 30 + name.length + data.length;
  }
  const cSize = central.reduce((s, p) => s + p.length, 0);
  const end = new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cSize), ...u32(off), ...u16(0)]);
  return new Blob([...parts, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ---------- بيانات التقرير ----------
const RCOLS = [
  ['التاريخ والتوقيت', 24], ['المادة', 20], ['اسم المقدم', 22], ['اسم الضيف', 18], ['اسم الحلقة', 40],
  ['رقم تواصل الضيف', 18], ['ملاحظات', 22], ['الجهة / القسم', 20], ['الاستديو', 14], ['الكونترول', 16], ['الحالة', 16],
];

function reportRows(list) {
  return list.map((b) => [
    `${D.day(b.start)} ${b.start.getDate()}/${b.start.getMonth() + 1} الساعة ${D.hm(b.start)} - ${D.hm(b.end)}`,
    b.title || '-',
    b.presenters.map((p) => p.name).join('، ') || '-',
    b.guestName || 'لا يحتاج',
    b.episode || '-',
    b.guestPhone || '-',
    b.notes || '',
    deptKind(b.entity) ? b.entity : `${b.entity} (${b.dept})`,
    b.studio,
    b.control || '-',
    b.mixStatus === 'received' ? 'استلمها الناشر ✔' : b.mixStatus === 'ready' ? 'المكساج جاهز' : b.isDone ? 'منجزة ✔' : b.stateText,
  ]);
}

function reportSummary(list) {
  const hrs = (s) => list.filter((b) => b.studioId === s).reduce((t, b) => t + (b.end - b.start) / 3600000, 0);
  const f = (n) => (Math.round(n * 10) / 10).toString();
  return [
    ['عدد الحجوزات', String(list.length)],
    ['المهام المنجزة', String(list.filter((b) => b.isDone).length)],
    ['غير المنجزة', String(list.filter((b) => !b.isDone).length)],
    ['ساعات الاستديو الأول', f(hrs(1))],
    ['ساعات الاستديو الثاني', f(hrs(2))],
  ];
}

// ---------- Excel ----------
const xe = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
const colL = (i) => String.fromCharCode(65 + i);

function buildXlsx(title, subtitle, list, footer) {
  const n = RCOLS.length, last = colL(n - 1);
  const rows = [];
  const cell = (r, c, v, s) => `<c r="${colL(c)}${r}" t="inlineStr" s="${s}"><is><t xml:space="preserve">${xe(v)}</t></is></c>`;
  const row = (r, cells, ht) => rows.push(`<row r="${r}"${ht ? ` ht="${ht}" customHeight="1"` : ''}>${cells}</row>`);
  const fill = (r, s, first) => Array.from({ length: n }, (_, c) => c === 0 ? cell(r, 0, first, s) : `<c r="${colL(c)}${r}" s="${s}"/>`).join('');

  row(1, fill(1, 1, 'إذاعة الجيش العربي السوري — هنا صوت الجيش العربي السوري'), 22);
  row(2, fill(2, 1, ''), 14); row(3, fill(3, 1, ''), 14);
  row(4, fill(4, 2, title), 20); row(5, fill(5, 2, subtitle), 20);
  row(6, RCOLS.map((c, i) => cell(6, i, c[0], 3)).join(''), 30);
  let r = 7;
  reportRows(list).forEach((vals, k) => { row(r, vals.map((v, i) => cell(r, i, v, k % 2 ? 5 : 4)).join(''), 30); r++; });
  if (!list.length) { row(r, fill(r, 4, 'لا توجد حجوزات ضمن هذه الفترة'), 26); r++; }
  r++;
  const sumStart = r;
  reportSummary(list).forEach(([k, v]) => { row(r, cell(r, 0, k, 6) + cell(r, 1, v, 7), 22); r++; });
  r++;
  row(r, cell(r, 0, footer, 8), 18);

  const merges = [`A1:${last}3`, `A4:${last}4`, `A5:${last}5`];
  if (!list.length) merges.push(`A7:${last}7`);
  merges.push(`A${r}:${last}${r}`);

  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<sheetViews><sheetView rightToLeft="1" workbookViewId="0"><pane ySplit="6" topLeftCell="A7" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${RCOLS.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c[1]}" customWidth="1"/>`).join('')}</cols>
<sheetData>${rows.join('')}</sheetData>
<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>
<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;
  void sumStart;

  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="6">
 <font><sz val="11"/><name val="Arial"/></font>
 <font><b/><sz val="18"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>
 <font><b/><sz val="14"/><color rgb="FF054F43"/><name val="Arial"/></font>
 <font><b/><sz val="12"/><color rgb="FFFFFFFF"/><name val="Arial"/></font>
 <font><b/><sz val="11"/><color rgb="FF054F43"/><name val="Arial"/></font>
 <font><i/><sz val="9"/><color rgb="FF988561"/><name val="Arial"/></font>
</fonts>
<fills count="6">
 <fill><patternFill patternType="none"/></fill>
 <fill><patternFill patternType="gray125"/></fill>
 <fill><patternFill patternType="solid"><fgColor rgb="FF002623"/><bgColor indexed="64"/></patternFill></fill>
 <fill><patternFill patternType="solid"><fgColor rgb="FF054F43"/><bgColor indexed="64"/></patternFill></fill>
 <fill><patternFill patternType="solid"><fgColor rgb="FFE3EBE8"/><bgColor indexed="64"/></patternFill></fill>
 <fill><patternFill patternType="solid"><fgColor rgb="FFF6F3EA"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="2">
 <border><left/><right/><top/><bottom/><diagonal/></border>
 <border><left style="thin"><color rgb="FF988561"/></left><right style="thin"><color rgb="FF988561"/></right><top style="thin"><color rgb="FF988561"/></top><bottom style="thin"><color rgb="FF988561"/></bottom><diagonal/></border>
</borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="9">
 <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
 <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
 <xf numFmtId="0" fontId="2" fillId="4" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment horizontal="center" vertical="center" readingOrder="2"/></xf>
 <xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1" readingOrder="2"/></xf>
 <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1" readingOrder="2"/></xf>
 <xf numFmtId="0" fontId="0" fillId="5" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1" readingOrder="2"/></xf>
 <xf numFmtId="0" fontId="4" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2"/></xf>
 <xf numFmtId="0" fontId="4" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
 <xf numFmtId="0" fontId="5" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment horizontal="right" vertical="center" readingOrder="2"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

  return zip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
    { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><bookViews><workbookView/></bookViews><sheets><sheet name="التقرير" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Titles" localSheetId="0">'التقرير'!$6:$6</definedName></definedNames></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
    { name: 'xl/worksheets/sheet1.xml', data: sheet },
    { name: 'xl/styles.xml', data: styles },
  ]);
}

// ---------- صفحة رسمية للطباعة / PDF ----------
function buildReportHtml(title, subtitle, list, footer) {
  const rows = reportRows(list);
  return `<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
@font-face{font-family:T;src:url('fonts/Tajawal-Regular.ttf')}@font-face{font-family:T;src:url('fonts/Tajawal-Bold.ttf');font-weight:700}
@page{size:A4 landscape;margin:10mm}
*{-webkit-print-color-adjust:exact;print-color-adjust:exact;box-sizing:border-box}
body{font-family:T,Arial,sans-serif;margin:0;color:#161616;font-size:9.5pt}
.hd{background:#002623;color:#fff;display:flex;align-items:center;justify-content:space-between;padding:8px 14px;border-bottom:3px solid #B9A779}
.hd img{height:42px}.hd .r{text-align:left;font-size:9pt;line-height:1.6;color:#B9A779}
h1{font-size:15pt;color:#054F43;text-align:center;margin:10px 0 2px}.sub{text-align:center;color:#988561;margin-bottom:8px;font-weight:700}
table{width:100%;border-collapse:collapse}th{background:#054F43;color:#fff;padding:6px 4px;font-size:9pt;border:1px solid #988561}
td{border:1px solid #c9bf9f;padding:5px 4px;text-align:center;vertical-align:middle}tr:nth-child(even) td{background:#F6F3EA}
thead{display:table-header-group}tr{page-break-inside:avoid}
.sum{display:flex;gap:8px;margin-top:10px}.sum div{flex:1;border:1px solid #988561;background:#E3EBE8;padding:6px;text-align:center}
.sum b{display:block;font-size:14pt;color:#054F43}
.ft{margin-top:10px;border-top:1px solid #B9A779;padding-top:4px;font-size:8pt;color:#988561;display:flex;justify-content:space-between}
</style></head><body>
<div class="hd"><img src="img/logo_h_dark.png"><div class="r">الجمهورية العربية السورية<br>وزارة الدفاع — إدارة البرامج والإنتاج</div></div>
<h1>${esc(title)}</h1><div class="sub">${esc(subtitle)}</div>
<table><thead><tr>${RCOLS.map((c) => `<th>${c[0]}</th>`).join('')}</tr></thead><tbody>
${rows.length ? rows.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${RCOLS.length}">لا توجد حجوزات ضمن هذه الفترة</td></tr>`}
</tbody></table>
<div class="sum">${reportSummary(list).map(([k, v]) => `<div>${k}<b>${v}</b></div>`).join('')}</div>
<div class="ft"><span>إذاعة الجيش العربي السوري | هنا صوت الجيش العربي السوري</span><span>${esc(footer)}</span></div>
</body></html>`;
}

// ---------- حفظ وفتح الملفات ----------
function blobToB64(blob) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1] || '');
    r.onerror = rej;
    r.readAsDataURL(blob);
  });
}

/** mode: 'open' يفتح الملف ببرنامج الموبايل، 'save' يحفظه بالتنزيلات */
async function deliverFile(blob, name, mode) {
  if (N && N.saveFile) {
    N.saveFile(name, await blobToB64(blob), mode);
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

function printHtml(html, title) {
  if (N && N.printHtml) return N.printHtml(html, title);
  const w = window.open('', '_blank');
  if (!w) return toast('اسمح بالنوافذ المنبثقة للطباعة', null, true);
  w.document.write(html.replace('<head>', `<head><base href="${location.href.replace(/[^/]*$/, '')}">`));
  w.document.close();
  setTimeout(() => w.print(), 600);
}
