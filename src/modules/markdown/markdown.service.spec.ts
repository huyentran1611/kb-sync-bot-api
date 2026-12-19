import { MarkdownService } from './markdown.service.js';

const URL = 'https://support.optisigns.com/hc/en-us/articles/1-Add-YouTube';

describe('MarkdownService', () => {
  const svc = new MarkdownService();
  const md = (html: string) => svc.htmlToMarkdown(html, URL);

  it('produces the required document layout', () => {
    const doc = svc.toDocument({ title: ' Add a YouTube Video ', url: URL, html: '<p>Hello <b>world</b></p>' });
    expect(doc).toBe(`# Add a YouTube Video\n\nArticle URL: ${URL}\n\nHello **world**\n`);
  });

  it('preserves headings, paragraphs, lists and links', () => {
    const out = md(`
      <h2>Steps</h2><p>Open the <a href="https://app.optisigns.com/">portal</a>.</p>
      <ul><li>First</li><li>Second</li></ul><ol><li>One</li><li>Two</li></ol>`);
    expect(out).toContain('## Steps');
    expect(out).toContain('Open the [portal](https://app.optisigns.com/).');
    expect(out).toMatch(/^- First$/m);
    expect(out).toMatch(/^- Second$/m);
    expect(out).toMatch(/^1\. One$/m);
    expect(out).toMatch(/^2\. Two$/m);
  });

  it('keeps code blocks fenced and untouched', () => {
    const out = md('<pre><code>npm run sync\n  --dry-run</code></pre>');
    expect(out).toContain('```\nnpm run sync\n  --dry-run\n```');
  });

  it('does not collapse spacing inside code blocks that look like lists', () => {
    const out = md('<pre><code>-   keep   this</code></pre>');
    expect(out).toContain('-   keep   this');
  });

  it('removes scripts, styles, navigation, forms, ads and images', () => {
    const out = md(`
      <script>alert(1)</script><style>p{}</style><nav>Menu</nav><form><input></form>
      <div class="ad">Buy now</div><aside>Side</aside><footer>Foot</footer>
      <img src="x.png" alt="shot"><p>Real content</p>`);
    expect(out).toBe('Real content');
  });

  it('turns relative links into absolute ones and unwraps in-page anchors', () => {
    const out = md('<p><a href="/hc/en-us/articles/2-Other">other</a> and <a href="#top">top</a></p>');
    expect(out).toContain('[other](https://support.optisigns.com/hc/en-us/articles/2-Other)');
    expect(out).toContain('and top');
    expect(out).not.toContain('#top');
  });

  it('drops empty elements', () => {
    expect(md('<p>&nbsp;</p><div><span></span></div><p>Text</p>')).toBe('Text');
  });

  it('renders tables as GFM tables, even without a header row', () => {
    const out = md('<table><tr><td>Name</td><td>Value</td></tr><tr><td>a</td><td>1</td></tr></table>');
    expect(out).toContain('| Name | Value |');
    expect(out).toContain('| --- | --- |');
    expect(out).toContain('| a | 1 |');
  });

  it('keeps table cells on one line', () => {
    const out = md('<table><thead><tr><th>A</th></tr></thead><tbody><tr><td><p>one</p><p>two</p></td></tr></tbody></table>');
    const row = out.split('\n').find((l) => l.includes('one'))!;
    expect(row).toContain('two');
  });

  it('leaves no HTML tags behind', () => {
    const out = md('<div style="color:red"><span><strong>Bold</strong> text</span></div>');
    expect(out).toBe('**Bold** text');
  });

  it('is deterministic and the SHA-256 changes only when content changes', () => {
    const doc = (html: string) => svc.toDocument({ title: 'T', url: URL, html });
    expect(svc.hash(doc('<p>a</p>'))).toBe(svc.hash(doc('<p>a</p>')));
    expect(svc.hash(doc('<p>a</p>'))).not.toBe(svc.hash(doc('<p>b</p>')));
    expect(svc.hash('x')).toBe('2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881');
  });

  it('handles empty bodies', () => {
    expect(svc.toDocument({ title: 'T', url: URL, html: '' })).toBe(`# T\n\nArticle URL: ${URL}\n`);
  });
});
