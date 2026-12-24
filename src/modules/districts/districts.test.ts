import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { Authz } from '../../authz/authz.js';
import type { ServiceContext } from '../../graphql/context.js';
import { districtMatchReason, locationMatch, placeMatchReason, sharedLegislativeDistrict, withoutZip } from '../lookup/match-reasons.js';
import { ACS_LAYERS, parseAcs, parseGazetteer, unzipSingle } from './census-stats.js';
import { countyName, displayCode, kindLabel, legislativeDistrict, levelLabel, officialName, ordinal, type PlaceIdentity } from './district-labels.js';
import { tigerFileUrl } from './districts.repo.js';
import { DistrictsService, type DistrictStore } from './districts.service.js';
import { seatMatches } from './election-catalog.js';
import { groupMunicipalities, looseKey } from './boundary-layers.js';

function place(input: Partial<PlaceIdentity> & Pick<PlaceIdentity, 'type' | 'name'>): PlaceIdentity {
  return { state: 'MD', geoid: null, districtCode: null, ...input };
}

describe('district labels', () => {
  it('codes and names Maryland districts the way residents read them', () => {
    const cd = place({ type: 'CONGRESSIONAL_DISTRICT', name: 'Congressional District 8', districtCode: '08' });
    expect(displayCode(cd)).toBe('MD-08');
    expect(officialName(cd)).toBe("Maryland's 8th Congressional District");
    expect(kindLabel(cd)).toBe('Federal Legislative District');
    expect(levelLabel(cd.type)).toBe('Federal');

    const senate = place({ type: 'STATE_SENATE_DISTRICT', name: 'State Senate District 17', districtCode: '017' });
    const house = place({ type: 'STATE_HOUSE_DISTRICT', name: 'State Legislative District 1A', districtCode: '01A' });
    expect(displayCode(senate)).toBe('MD LD-17');
    expect(officialName(senate)).toBe('Maryland Legislative District 17');
    expect(kindLabel(senate)).toBe('State Legislative District');
    expect(legislativeDistrict(senate)).toEqual({ number: '17', name: 'Legislative District 17' });
    expect(displayCode(house)).toBe('MD LD-1A');
    expect(legislativeDistrict(house)).toEqual({ number: '1', name: 'Legislative District 1' });

    const council = place({ type: 'COUNTY_COUNCIL_DISTRICT', name: 'Council District 3', parentName: 'Montgomery' });
    expect(displayCode(council)).toBe('Council District 3');
    expect(officialName(council)).toBe('Montgomery County Council District 3');
    const board = place({ type: 'SCHOOL_BOARD_DISTRICT', name: 'Board of Education District 2', parentName: 'Montgomery' });
    expect(officialName(board)).toBe('Montgomery County Board of Education District 2');
    expect(officialName(place({ type: 'MUNICIPALITY', name: 'Rockville' }))).toBe('Rockville, Maryland');
    expect(officialName(place({ type: 'COUNTY', name: 'Baltimore city' }))).toBe('Baltimore city, Maryland');
    expect(officialName(place({ type: 'STATE', name: 'Maryland' }))).toBe('State of Maryland');
  });

  it('uses separate senate and house codes outside shared-district states, and stored overrides first', () => {
    const va = place({ type: 'STATE_HOUSE_DISTRICT', name: 'State House District 12', state: 'VA', districtCode: '012' });
    expect(displayCode(va)).toBe('VA HD-12');
    expect(officialName(va)).toBe('Virginia House of Delegates District 12');
    expect(kindLabel(va)).toBe('State House District');
    expect(legislativeDistrict(va)).toBeNull();
    const atLarge = place({ type: 'CONGRESSIONAL_DISTRICT', name: 'Congressional District (at Large)', state: 'WY', districtCode: '00' });
    expect(displayCode(atLarge)).toBe('WY-AL');
    expect(officialName(atLarge)).toBe("Wyoming's At-Large Congressional District");
    const wmata = place({ type: 'SPECIAL_DISTRICT', name: 'Transit Zone', kindLabel: 'Public Authority Service Area', officialName: 'WMATA Transit Zone' });
    expect(kindLabel(wmata)).toBe('Public Authority Service Area');
    expect(officialName(wmata)).toBe('WMATA Transit Zone');
  });

  it('writes ordinals and county names', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101].map(ordinal)).toEqual([
      '1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '101st',
    ]);
    expect(countyName('Montgomery')).toBe('Montgomery County');
    expect(countyName('Baltimore city')).toBe('Baltimore city');
    expect(countyName('Orleans Parish')).toBe('Orleans Parish');
  });

  it('links a TIGER boundary to its exact Census file', () => {
    expect(tigerFileUrl('CONGRESSIONAL_DISTRICT', 'MD', 'TIGER2025')).toBe(
      'https://www2.census.gov/geo/tiger/TIGER2025/CD/tl_2025_24_cd119.zip',
    );
    expect(tigerFileUrl('STATE_HOUSE_DISTRICT', 'MD', 'TIGER2025')).toBe(
      'https://www2.census.gov/geo/tiger/TIGER2025/SLDL/tl_2025_24_sldl.zip',
    );
    expect(tigerFileUrl('COUNTY_COUNCIL_DISTRICT', 'MD', '2022')).toBeNull();
    expect(tigerFileUrl('MUNICIPALITY', 'MD', 'MDP-2021-11-18')).toBeNull();
  });
});

describe('match reasons', () => {
  const zipMatch = { method: 'ZIP' as const, precise: null };
  const addressMatch = { method: 'ADDRESS' as const, precise: true };

  it('says what each status rests on, without calling a postal city a municipality', () => {
    expect(placeMatchReason('ESTIMATED', { name: 'Congressional District 8', type: 'CONGRESSIONAL_DISTRICT' }, zipMatch, '20850')).toBe(
      'Based on ZIP code 20850; enter a street address to confirm.',
    );
    expect(placeMatchReason('NEEDS_CONFIRMATION', { name: 'Rockville', type: 'MUNICIPALITY', partial: true }, zipMatch, '20850')).toBe(
      'Only part of ZIP code 20850 is in Rockville; enter a street address to confirm.',
    );
    expect(placeMatchReason('CONFIRMED', { name: 'Rockville', type: 'MUNICIPALITY' }, addressMatch, null)).toBe(
      'Your street address is inside this boundary.',
    );
    expect(placeMatchReason('ESTIMATED', { name: 'X', type: 'COUNTY', near: true }, addressMatch, null)).toMatch(/close to this boundary/);
    expect(districtMatchReason('MUNICIPALITY', 'NOT_APPLICABLE', [], 'MD', addressMatch, null)).toBe(
      'This location is outside every incorporated city or town.',
    );
    expect(districtMatchReason('SPECIAL', 'DATA_UNAVAILABLE', [], 'MD', addressMatch, null)).toMatch(/no verified special district/);
  });

  it('drops the ZIP code from reasons on a shared card', () => {
    expect(withoutZip('Based on ZIP code 20850; enter a street address to confirm.')).toBe(
      'Based on the ZIP code; enter a street address to confirm.',
    );
    expect(withoutZip('ZIP code 20850 crosses more than one district; enter a street address to choose.')).toBe(
      'The ZIP code crosses more than one district; enter a street address to choose.',
    );
  });

  it('pairs a shared legislative district only when both chambers agree', () => {
    const senate = { id: 's', name: 'State Senate District 17', type: 'STATE_SENATE_DISTRICT' as const, state: 'MD', matchStatus: 'CONFIRMED' as const };
    const house = { id: 'h', name: 'State Legislative District 17', type: 'STATE_HOUSE_DISTRICT' as const, state: 'MD', matchStatus: 'CONFIRMED' as const };
    expect(sharedLegislativeDistrict([senate, house])).toEqual({ number: '17', name: 'Legislative District 17' });
    expect(sharedLegislativeDistrict([senate, { ...house, name: 'State Legislative District 18' }])).toBeNull();
    expect(sharedLegislativeDistrict([senate])).toBeNull();
  });

  it('reports the location match with typical accuracy for the geocoder precision', () => {
    const levelDetail = { levels: [], precise: true, precision: 'ROOFTOP' };
    expect(locationMatch({ method: 'ADDRESS', confidence: 'EXACT', levelDetail })).toEqual({
      status: 'CONFIRMED',
      method: 'ADDRESS',
      accuracyMeters: 10,
    });
    expect(locationMatch({ method: 'ZIP', confidence: 'LIKELY', levelDetail: { levels: [] } })).toEqual({
      status: 'ESTIMATED',
      method: 'ZIP',
      accuracyMeters: null,
    });
    expect(locationMatch({ method: 'ZIP', confidence: 'MULTIPLE', levelDetail: { levels: [] } }).status).toBe('NEEDS_CONFIRMATION');
    expect(
      locationMatch({ method: 'ADDRESS', confidence: 'LIKELY', levelDetail: { levels: [], precise: false, precision: 'APPROXIMATE' } }),
    ).toEqual({ status: 'ESTIMATED', method: 'ADDRESS', accuracyMeters: 1000 });
  });
});

describe('Census stats parsing', () => {
  it('reads land area from a zipped Gazetteer file', () => {
    const text = 'USPS|GEOID|GEOIDFQ|ALAND|AWATER|ALAND_SQMI|AWATER_SQMI|INTPTLAT|INTPTLONG\nMD|2408|5001900US2408|1|2|1133.123|4.5|39|-77\n';
    const body = deflateRawSync(Buffer.from(text));
    const name = Buffer.from('gaz.txt');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(0, 42);
    const centralOffset = local.length + name.length + body.length;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt32LE(centralOffset, 16);
    const zip = Buffer.concat([local, name, body, central, name, end]);
    expect(parseGazetteer(unzipSingle(zip).toString('utf8'))).toEqual(new Map([['2408', 1133.123]]));
  });

  it('reads ACS population and skips missing-estimate sentinels', () => {
    const layer = ACS_LAYERS.find((row) => row.types.includes('CONGRESSIONAL_DISTRICT'));
    if (!layer) throw new Error('missing layer');
    const rows = [
      ['B01003_001E', 'state', 'congressional district'],
      ['776000', '24', '08'],
      ['-666666666', '24', '09'],
    ];
    expect(parseAcs(rows, layer)).toEqual(new Map([['2408', 776000]]));
  });
});

describe('boundary layer and election catalog helpers', () => {
  it('matches municipal names loosely and keeps the latest annexation date', () => {
    expect(looseKey('Town of Chevy Chase Section Three')).toBe(looseKey('Chevy Chase Section 3'));
    const shapes = groupMunicipalities(
      [
        { name: 'Rockville', date: Date.parse('2019-01-01T00:00:00Z'), geometry: { type: 'Polygon', coordinates: [] } },
        { name: 'ROCKVILLE', date: Date.parse('2021-11-18T00:00:00Z'), geometry: { type: 'Polygon', coordinates: [] } },
        { name: 'Barnesville', date: Date.parse('1997-01-01T00:00:00Z'), geometry: { type: 'Polygon', coordinates: [] } },
      ],
      '1997-01-01',
    );
    const byKey = new Map(shapes.map((shape) => [shape.key, shape]));
    expect(byKey.get('rockville')?.effectiveStart).toBe('2021-11-18');
    expect(byKey.get('rockville')?.geometry.geometries).toHaveLength(2);
    expect(byKey.get('barnesville')?.effectiveStart).toBeNull();
  });

  it('selects seats by type, geoid prefix and holder', () => {
    const seat = {
      id: 'o1',
      name: 'Board of Education Member (At-Large)',
      jurisdiction: { type: 'SCHOOL_DISTRICT', geoid: '2400480', state: 'MD' },
      holder: 'Rita Montoya',
    };
    expect(seatMatches({ jurisdictionType: 'SCHOOL_DISTRICT', geoid: '2400480', officeName: 'At-Large', holderName: 'Montoya' }, seat)).toBe(true);
    expect(seatMatches({ jurisdictionType: 'SCHOOL_DISTRICT', geoid: '2400480', officeName: 'At-Large', holderName: 'Lazo' }, seat)).toBe(false);
    expect(seatMatches({ jurisdictionType: 'SCHOOL_DISTRICT', geoidPrefix: '24', officeName: '^Board of Education' }, seat)).toBe(true);
    expect(seatMatches({ jurisdictionType: 'COUNTY', geoidPrefix: '24', officeName: '^Board of Education' }, seat)).toBe(false);
  });
});

describe('DistrictsService.atPoint', () => {
  function ctx(): ServiceContext {
    const principal = { kind: 'anonymous' } as const;
    return { requestId: 'r', principal, authz: new Authz(principal), ipHash: 'ip' };
  }

  it('returns every containing place as confirmed, reading only', async () => {
    const calls: Array<[number, number]> = [];
    const store: DistrictStore = {
      placesAtPoint: (lng, lat) => {
        calls.push([lng, lat]);
        return Promise.resolve([{ id: 'p1', name: 'Rockville', type: 'MUNICIPALITY', state: 'MD' }]);
      },
      details: () => Promise.resolve(new Map()),
    };
    const svc = new DistrictsService({ store });
    const places = await svc.atPoint(ctx(), { lat: 39.0839731, lng: -77.1527578 });
    expect(calls).toEqual([[-77.152758, 39.083973]]);
    expect(places).toEqual([
      { id: 'p1', name: 'Rockville', type: 'MUNICIPALITY', state: 'MD', matchStatus: 'CONFIRMED', matchReason: 'This point is inside the boundary.', details: null },
    ]);
  });

  it('rejects coordinates out of range', async () => {
    const store: DistrictStore = { placesAtPoint: () => Promise.resolve([]), details: () => Promise.resolve(new Map()) };
    const svc = new DistrictsService({ store });
    await expect(svc.atPoint(ctx(), { lat: 91, lng: 0 })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(svc.atPoint(ctx(), { lat: 0, lng: -181 })).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});
