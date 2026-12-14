import { describe, expect, it } from 'vitest';
import { stateCode } from './states.js';

describe('stateCode', () => {
  it('accepts a postal code or a state name in any case', () => {
    expect(stateCode('MD')).toBe('MD');
    expect(stateCode(' md ')).toBe('MD');
    expect(stateCode('Maryland')).toBe('MD');
    expect(stateCode('new   hampshire')).toBe('NH');
    expect(stateCode('District of Columbia')).toBe('DC');
  });

  it('gives null for anything else', () => {
    expect(stateCode('')).toBeNull();
    expect(stateCode('ZZ')).toBeNull();
    expect(stateCode('Marylandia')).toBeNull();
  });
});
