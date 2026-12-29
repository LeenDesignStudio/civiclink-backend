import { describe, expect, it } from 'vitest';
import { municipalityOptions, plainMunicipalityName } from './municipality-names.js';

describe('plainMunicipalityName', () => {
  it('drops the Census legal type and a geoid suffix, but keeps words that are part of the name', () => {
    expect(plainMunicipalityName('Somerset town')).toBe('Somerset');
    expect(plainMunicipalityName('Frederick city')).toBe('Frederick');
    expect(plainMunicipalityName('Baltimore (2404000)')).toBe('Baltimore');
    expect(plainMunicipalityName('Ocean City')).toBe('Ocean City');
    expect(plainMunicipalityName('Garrett Park')).toBe('Garrett Park');
    expect(plainMunicipalityName('town')).toBe('town');
  });
});

describe('municipalityOptions', () => {
  it('sorts by name, ignoring case, and keeps the stored name when plain names would clash', () => {
    const options = municipalityOptions([
      { id: 'c', name: 'Rockville', hasBoundary: true },
      { id: 'a', name: 'annapolis', hasBoundary: true },
      { id: 'b', name: 'Baltimore (2404000)', hasBoundary: false },
      { id: 'd', name: 'Example city', hasBoundary: true },
      { id: 'e', name: 'Example township', hasBoundary: true },
    ]);
    expect(options).toEqual([
      { placeId: 'a', name: 'annapolis', boundaryAvailable: true },
      { placeId: 'b', name: 'Baltimore', boundaryAvailable: false },
      { placeId: 'd', name: 'Example city', boundaryAvailable: true },
      { placeId: 'e', name: 'Example township', boundaryAvailable: true },
      { placeId: 'c', name: 'Rockville', boundaryAvailable: true },
    ]);
  });
});
