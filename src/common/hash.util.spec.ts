import { sha256 } from './hash.util.js';

describe('sha256', () => {
  it('matches a known test vector', () => {
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
  it('is deterministic and content-sensitive', () => {
    expect(sha256('a')).toBe(sha256('a'));
    expect(sha256('a')).not.toBe(sha256('b'));
  });
  it('hashes the UTF-8 bytes of non-ASCII text', () => {
    // "é" is the two bytes c3 a9 in UTF-8
    expect(sha256('é')).toBe('4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c');
  });
});
