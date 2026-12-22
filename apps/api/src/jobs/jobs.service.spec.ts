import { describe, expect, it } from 'vitest';
import { normalizePersian } from './jobs.service.js';

describe('normalizePersian', () => {
  it('normalizes Arabic yeh and kaf to Persian forms', () => {
    expect(normalizePersian('ي ك')).toBe('ی ک');
  });

  it('normalizes half-space and repeated whitespace', () => {
    expect(normalizePersian('نرم‌افزار   حسابداری')).toBe('نرم افزار حسابداری');
  });

  it('normalizes Persian and Arabic digits to ASCII', () => {
    expect(normalizePersian('۱۲۳ ٤٥٦')).toBe('123 456');
  });

  it('removes Arabic diacritics and normalizes compatibility characters', () => {
    expect(normalizePersian('كِتاب')).toBe('کتاب');
  });
});
