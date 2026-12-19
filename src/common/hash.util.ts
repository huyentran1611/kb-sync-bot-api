import { createHash } from 'node:crypto';

/** SHA-256 (hex) of a UTF-8 string; used to detect changed articles. */
export function sha256(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}
