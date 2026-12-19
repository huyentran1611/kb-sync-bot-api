import { Injectable } from '@nestjs/common';
import * as cheerio from 'cheerio';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import { sha256 } from '../../common/hash.util.js';

export interface MarkdownInput {
  title: string;
  url: string;
  /** Article body HTML (as published on the support site). */
  html: string;
}

/** Elements that are never article content. */
const REMOVE_SELECTORS = [
  'script', 'style', 'noscript', 'iframe', 'object', 'embed', 'form', 'button', 'input', 'select',
  'textarea', 'svg', 'canvas', 'nav', 'header', 'footer', 'aside', '[aria-hidden="true"]',
  '.article-votes', '.article-vote', '.article-comments', '.article-attachments', '.article-relatives',
  '.share', '.social-share', '.sidebar', '.breadcrumbs', '.advert', '.ad', '.ads',
  'img', 'picture', 'video', 'audio', 'source',
].join(',');

@Injectable()
export class MarkdownService {
  private readonly turndown = this.createTurndown();

  /**
   * Clean the article HTML and produce the document uploaded to the vector store:
   *
   *   # Title
   *
   *   Article URL: https://...
   *
   *   Article content...
   */
  toDocument({ title, url, html }: MarkdownInput): string {
    const body = this.htmlToMarkdown(html, url);
    return `# ${title.trim()}\n\nArticle URL: ${url}\n\n${body}\n`.replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '\n');
  }

  htmlToMarkdown(html: string, baseUrl: string): string {
    const $ = cheerio.load(html ?? '', {}, false);

    $(REMOVE_SELECTORS).remove();
    this.normalizeLinks($, baseUrl);
    this.flattenTables($);
    this.removeEmpty($);

    const markdown = this.turndown.turndown($.html());
    return tidyListSpacing(markdown)
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  /** SHA-256 (hex) of a document; used for change detection. */
  hash(document: string): string {
    return sha256(document);
  }

  private normalizeLinks($: cheerio.CheerioAPI, baseUrl: string): void {
    $('a').each((_, el) => {
      const a = $(el);
      const href = (a.attr('href') ?? '').trim();
      // in-page anchors and script links are meaningless once the page is gone: keep only the text
      if (!href || href.startsWith('#') || /^javascript:/i.test(href)) {
        a.replaceWith(a.contents());
        return;
      }
      try {
        a.attr('href', new URL(href, baseUrl).toString());
      } catch {
        a.replaceWith(a.contents());
      }
    });
  }

  /** GFM tables need a header row and single-line cells. */
  private flattenTables($: cheerio.CheerioAPI): void {
    $('table').each((_, table) => {
      const t = $(table);
      t.find('td, th').each((__, cell) => {
        const c = $(cell);
        c.find('br').replaceWith(' ');
        c.find('ul, ol').each((___, list) => {
          $(list).replaceWith($(list).contents());
        });
        c.find('p, div, li').each((___, block) => {
          $(block).replaceWith(`${$(block).html() ?? ''} `);
        });
      });
      if (t.find('th').length === 0) {
        t.find('tr').first().children('td').each((__, td) => {
          $(td).replaceWith(`<th>${$(td).html() ?? ''}</th>`);
        });
      }
    });
  }

  private removeEmpty($: cheerio.CheerioAPI): void {
    // repeat: removing an empty child can make its parent empty
    for (let i = 0; i < 3; i++) {
      $('p, span, div, strong, em, b, i, u, li, ul, ol, h1, h2, h3, h4, h5, h6, section, blockquote, a')
        .filter((_, el) => {
          const e = $(el);
          return !e.text().trim() && e.find('table, pre, code, hr, br').length === 0;
        })
        .remove();
    }
  }

  private createTurndown(): TurndownService {
    const td = new TurndownService({
      headingStyle: 'atx',
      codeBlockStyle: 'fenced',
      bulletListMarker: '-',
      emDelimiter: '_',
      hr: '---',
      linkStyle: 'inlined',
    });
    td.use(gfm);
    return td;
  }
}

/** Turndown emits "-   item"; make it "- item" (leaving fenced code blocks untouched). */
function tidyListSpacing(markdown: string): string {
  let inFence = false;
  return markdown
    .split('\n')
    .map((line) => {
      if (/^\s*```/.test(line)) inFence = !inFence;
      return inFence ? line : line.replace(/^(\s*)([-*+]|\d+\.)\s{2,}(?=\S)/, '$1$2 ');
    })
    .join('\n');
}
