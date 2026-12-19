import { slugify } from './slug.util.js';

describe('slugify', () => {
  it('lowercases and joins words with dashes', () => {
    expect(slugify('How to Add a YouTube Video')).toBe('how-to-add-a-youtube-video');
  });
  it('strips punctuation, accents and extra separators', () => {
    expect(slugify('  Café -- Menus: "Daily" Specials!!  ')).toBe('cafe-menus-daily-specials');
  });
  it('spells out ampersands', () => {
    expect(slugify('Screens & Playlists')).toBe('screens-and-playlists');
  });
  it('limits the length without leaving a trailing dash', () => {
    const slug = slugify('word '.repeat(50), 20);
    expect(slug.length).toBeLessThanOrEqual(20);
    expect(slug.endsWith('-')).toBe(false);
  });
  it('falls back for titles with no usable characters', () => {
    expect(slugify('???')).toBe('article');
    expect(slugify('日本語')).toBe('article');
  });
});
