/**
 * Парсер выдачи Google: извлечение ссылок, заголовков, сниппетов и ссылки на следующую страницу.
 * Используются только регулярные выражения. Результат сохраняется в CSV (UTF-8).
 */

import fs from 'fs';
import path from 'path';

// ——— Конфигурация ———

const ENCODING: BufferEncoding = 'utf8';
const UTF8_BOM = '\uFEFF';
const ROOT_DIR = path.resolve(__dirname, '..');
const HTML_PATH = path.join(ROOT_DIR, 'get taxi - Поиск в Google.html');
const CSV_PATH = path.join(ROOT_DIR, 'results.csv');

// ——— Типы ———

interface SearchResult {
  link: string;
  title: string;
  description: string;
}

// ——— CSV (RFC 4180, читаемый вид для русского) ———

/**
 * Экранирует поле для CSV: кавычки удваиваются, поля с запятой/переносом оборачиваются в кавычки.
 */
function escapeCsvField(value: string): string {
  const normalized = value.replace(/\r?\n/g, ' ').trim();
  if (/[",\r\n]/.test(normalized)) {
    return `"${normalized.replace(/"/g, '""')}"`;
  }
  return normalized;
}

/**
 * Формирует одну строку CSV (разделитель — запятая).
 */
function toCsvRow(link: string, title: string, description: string, nextPage: string): string {
  return [
    escapeCsvField(link),
    escapeCsvField(title),
    escapeCsvField(description),
    escapeCsvField(nextPage),
  ].join(',');
}

// ——— HTML: декодирование сущностей (нормальный вид русского текста) ———

function decodeHtmlEntities(text: string): string {
  let result = text.trim();
  result = result.replace(/&nbsp;/g, ' ');
  result = result.replace(/&amp;/g, '&');
  result = result.replace(/&lt;/g, '<');
  result = result.replace(/&gt;/g, '>');
  result = result.replace(/&quot;/g, '"');
  result = result.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) =>
    String.fromCharCode(parseInt(hex, 16))
  );
  result = result.replace(/&#(\d+);/g, (_, dec) =>
    String.fromCharCode(Number(dec))
  );
  return result;
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

// ——— Парсинг выдачи (только regex) ———

/** Класс блока с ссылкой на результат в разметке Google */
const RE_RESULT_BLOCK = /<div class="yuRUbf"/;
const RE_LINK = /href="(https?:\/\/[^"]+)"/;
const RE_TITLE = /<h3[^>]*>([^<]*)<\/h3>/;
const RE_SNIPPET_DIV = /class="VwiC3b[^"]*"[^>]*>([\s\S]*?)<\/div>/;
const RE_SNIPPET_SPAN = /class="VwiC3b[^"]*"[^>]*>([^<]+)/;

function extractResults(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const searchStart = html.indexOf('id="search"');
  const searchEnd = html.indexOf('id="bfoot"');
  const section =
    searchEnd > 0 ? html.slice(searchStart, searchEnd) : html.slice(searchStart);

  const blocks = section.split(RE_RESULT_BLOCK);

  for (let i = 1; i < blocks.length; i++) {
    const block = blocks[i];
    const linkMatch = block.match(RE_LINK);
    if (!linkMatch) continue;

    const link = linkMatch[1];
    if (link.includes('google.com')) continue;

    const titleMatch = block.match(RE_TITLE);
    const title = titleMatch ? decodeHtmlEntities(titleMatch[1]) : '';

    let description = '';
    const vwiDiv = block.match(RE_SNIPPET_DIV);
    if (vwiDiv) {
      description = decodeHtmlEntities(stripTags(vwiDiv[1]));
    } else {
      const vwiSpan = block.match(RE_SNIPPET_SPAN);
      if (vwiSpan) description = decodeHtmlEntities(vwiSpan[1]);
    }

    results.push({ link, title, description });
  }

  return results;
}

/** Варианты поиска ссылки на следующую страницу (страница 2) */
const RE_NEXT_ABSOLUTE = /href="(https?:\/\/www\.google\.com\/search\?q=[^"]*&(?:amp;)?start=10[^"]*)"/;
const RE_NEXT_RELATIVE = /href="(\/search\?q=[^"]*start=\d+[^"]*)"/;
const RE_NEXT_NEAR_LABEL = /href="(\/search\?q=[^"]+)"/;
const RE_TITLE_QUERY = /<title>([^<]+)<\/title>/i;
const TITLE_SUFFIXES = /\s*[-–—]\s*(?:Поиск в Google|Google Search)$/i;

function extractNextPageUrl(html: string): string {
  const absolute = html.match(RE_NEXT_ABSOLUTE);
  if (absolute) return absolute[1].replace(/&amp;/g, '&');

  const relative = html.match(RE_NEXT_RELATIVE);
  if (relative) return `https://www.google.com${relative[1].replace(/&amp;/g, '&')}`;

  const idx = html.indexOf('Следующая');
  if (idx >= 0) {
    const chunk = html.slice(idx, idx + 1500);
    const href = chunk.match(RE_NEXT_NEAR_LABEL);
    if (href) return `https://www.google.com${href[1].replace(/&amp;/g, '&')}`;
  }

  const titleMatch = html.match(RE_TITLE_QUERY);
  if (titleMatch) {
    const query = titleMatch[1].trim().replace(TITLE_SUFFIXES, '').trim();
    if (query) {
      return `https://www.google.com/search?q=${encodeURIComponent(query)}&start=10`;
    }
  }

  return '';
}

// ——— Точка входа ———

function main(): void {
  if (!fs.existsSync(HTML_PATH)) {
    console.error(`Файл не найден: ${HTML_PATH}`);
    process.exit(1);
  }

  const html = fs.readFileSync(HTML_PATH, ENCODING);
  const results = extractResults(html);
  const nextPageUrl = extractNextPageUrl(html);

  const header = 'link,title,description,next_page';
  const dataRows = results.map((r) => toCsvRow(r.link, r.title, r.description, ''));
  if (nextPageUrl) {
    dataRows.push(toCsvRow('', '', '', nextPageUrl));
  }
  const csvContent = UTF8_BOM + header + '\n' + dataRows.join('\n');

  fs.writeFileSync(CSV_PATH, csvContent, { encoding: ENCODING });

  console.log('Первые 3 результата:\n');
  results.slice(0, 3).forEach((r, i) => {
    console.log(`${i + 1}. ${r.title}`);
    console.log(`   ${r.link}`);
    console.log(`   ${r.description.slice(0, 80)}${r.description.length > 80 ? '…' : ''}\n`);
  });
  console.log(`Ссылка на страницу 2: ${nextPageUrl || '(не найдена)'}`);
  console.log(`Всего результатов: ${results.length}`);
  console.log(`CSV сохранён: ${CSV_PATH}`);
}

main();
