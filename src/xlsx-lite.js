'use strict';

// 极简 XLSX 读取：只用 zlib 解开 zip，再按 SpreadsheetML 取第一张表或指定表。
// 只服务「导出成绩表」这一场景：文本单元格、共享字符串、内联字符串、数字。
const zlib = require('node:zlib');

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
// 学校导出的成绩表只有几百 KB；给一个硬上限，避免误传大文件或压缩炸弹。
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
const MAX_COLUMNS = 16_384;
const MAX_CELLS = 1_000_000;

function readZipEntries(buffer) {
  if (!buffer || !buffer.length) throw new Error('文件为空');
  if (buffer.length > MAX_FILE_BYTES) throw new Error('文件超过 ' + Math.round(MAX_FILE_BYTES / 1024 / 1024) + 'MB，已拒绝解析');
  let eocd = -1;
  for (let i = buffer.length - 22; i >= 0 && i > buffer.length - 66_000; i--) {
    if (buffer.readUInt32LE(i) === EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 zip/xlsx：未找到目录结尾');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(offset) !== CENTRAL) break;
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    entries.set(name, { method, compressedSize, localOffset, nameLength });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readZipFile(buffer, entries, name) {
  const entry = entries.get(name);
  if (!entry) return null;
  const local = entry.localOffset;
  // 有的写入器在本地头里把文件名长度写成 0（用 data descriptor），以中央目录记录的长度为准。
  const nameLength = entry.nameLength || buffer.readUInt16LE(local + 26);
  const extraLength = buffer.readUInt16LE(local + 28);
  const start = local + 30 + nameLength + extraLength;
  const data = buffer.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) {
    const out = zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES });
    if (out.length > MAX_ENTRY_BYTES) throw new Error('解压后数据过大，已拒绝解析');
    return out;
  }
  throw new Error('不支持的压缩方式: ' + entry.method);
}

function decodeXml(text) {
  return String(text || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function textOf(xml) {
  // 富文本会拆成多个 <t>，全部拼接；其余标签去掉。
  const parts = [...String(xml || '').matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(m => m[1]);
  const raw = parts.length ? parts.join('') : String(xml || '').replace(/<[^>]+>/g, '');
  return decodeXml(raw).trim();
}

function columnIndex(ref) {
  const letters = String(ref || '').replace(/[^A-Z]/g, '');
  let index = 0;
  for (const ch of letters) {
    index = index * 26 + (ch.charCodeAt(0) - 64);
    if (index > MAX_COLUMNS) throw new Error('工作表列号超出 XLSX 范围');
  }
  return index - 1;
}

function prepareXml(xml) {
  return String(xml || '').replace(/<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<\?[\s\S]*?(?:\?>|$)|<!--[\s\S]*?(?:-->|$)/g, token => {
    if (token.startsWith('<!--')) {
      if (!token.endsWith('-->')) throw new Error('工作簿 XML 注释未闭合');
      return '';
    }
    const end = token.startsWith('<?') ? '?>' : ']]>';
    if (!token.endsWith(end)) throw new Error('工作簿 XML 节点未闭合');
    if (end === '?>') return token;
    // CDATA 是原样文本；先转义，避免后续把正文识别成标签或解码其中的实体。
    const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
    return token.slice('<![CDATA['.length, -end.length).replace(/[&<>]/g, char => entities[char]);
  });
}

function parseSheet(xml, shared, budget = { remaining: MAX_CELLS }) {
  const rows = [];
  for (const rowMatch of prepareXml(xml).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cellMatch[1] || '';
      const body = cellMatch[2] || '';
      const ref = /(?:^|\s)r="([A-Z]+)\d+"/.exec(attrs);
      const index = ref ? columnIndex(ref[1]) : cells.length;
      if (index >= MAX_COLUMNS) throw new Error('工作表列号超出 XLSX 范围');
      // 计入空白补位和实际解析的单元格（包括重复引用）。
      budget.remaining -= Math.max(1, index + 1 - cells.length);
      if (budget.remaining < 0) throw new Error('工作簿单元格数量超出限制');
      const type = /t="([^"]+)"/.exec(attrs);
      let value = '';
      if (type && type[1] === 's') {
        const idx = /<v>([\s\S]*?)<\/v>/.exec(body);
        value = idx ? (shared[Number(idx[1])] ?? '') : '';
      } else if (type && type[1] === 'inlineStr') {
        value = textOf(/<is>([\s\S]*?)<\/is>/.exec(body)?.[1] || body);
      } else {
        const raw = /<v>([\s\S]*?)<\/v>/.exec(body);
        value = raw ? decodeXml(raw[1]) : '';
      }
      while (cells.length < index) cells.push('');
      cells[index] = String(value ?? '').trim();
    }
    if (cells.some(cell => cell !== '')) rows.push(cells);
  }
  return rows;
}

function sheetNames(buffer, entries) {
  const workbook = readZipFile(buffer, entries, 'xl/workbook.xml');
  if (!workbook) return [];
  return [...workbook.toString('utf8').matchAll(/<sheet\b[^>]*name="([^"]*)"[^>]*r:id="([^"]*)"/g)]
    .map(match => ({ name: decodeXml(match[1]), rid: match[2] }));
}

function readXlsx(buffer) {
  const entries = readZipEntries(buffer);
  const sharedXml = readZipFile(buffer, entries, 'xl/sharedStrings.xml');
  const shared = sharedXml
    ? [...prepareXml(sharedXml.toString('utf8')).matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)].map(match => textOf(match[1]))
    : [];
  const names = sheetNames(buffer, entries);
  const sheets = [];
  const budget = { remaining: MAX_CELLS };
  const sheetPaths = [...entries.keys()].filter(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name)).sort();
  for (const path of sheetPaths) {
    const xml = readZipFile(buffer, entries, path);
    const index = Number((/sheet(\d+)\.xml$/.exec(path) || [])[1] || 0) - 1;
    sheets.push({ name: names[index]?.name || ('Sheet' + (index + 1)), rows: parseSheet(xml.toString('utf8'), shared, budget) });
  }
  return { sheets };
}

module.exports = { readXlsx, readZipEntries, readZipFile, parseSheet, columnIndex };
