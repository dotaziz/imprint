export const PAGE_CHARS = 3000;

function chop(paragraph: string, size: number) {
  const pieces: string[] = [];
  let rest = paragraph;
  while (rest.length > size) {
    let cut = rest.lastIndexOf(' ', size);
    if (cut < size / 2) cut = size;
    pieces.push(rest.slice(0, cut).trim()); rest = rest.slice(cut).trim();
  }
  if (rest) pieces.push(rest);
  return pieces;
}

/** Splits Markdown or plain text into ~3k-character pages at paragraph breaks. The server stores these pages and the reader shows them. */
export function textPages(text: string, size = PAGE_CHARS): { page: number; text: string }[] {
  const pages: string[] = [];
  let page = '';
  for (const paragraph of text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/)) {
    for (const piece of chop(paragraph.trim(), size)) {
      if (page && page.length + piece.length + 2 > size) { pages.push(page); page = ''; }
      page = page ? `${page}\n\n${piece}` : piece;
    }
  }
  if (page) pages.push(page);
  return pages.map((text, i) => ({ page: i + 1, text }));
}
