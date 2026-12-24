import { describe, expect, it } from 'vitest';
import { arcgisDistrictRecords, arcgisQueryUrl } from './arcgis.js';
import { parseBoundarySourceFile } from './source-catalog.js';
import { readFileSync } from 'node:fs';

const square = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] };
const config = {
  state: 'MD',
  parentGeoid: '24031',
  type: 'COUNTY_COUNCIL_DISTRICT' as const,
  field: 'COUNCIL',
  namePrefix: 'Council District',
  vintage: '2022',
};

describe('arcgis.boundaries', () => {
  it('asks the layer for GeoJSON in WGS 84', () => {
    const url = new URL(arcgisQueryUrl('https://example.gov/arcgis/rest/services/x/FeatureServer/0/', 'COUNCIL'));
    expect(url.pathname).toBe('/arcgis/rest/services/x/FeatureServer/0/query');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ outFields: 'COUNCIL', outSR: '4326', f: 'geojson' });
  });

  it('turns districts into county council jurisdictions under the county, in number order', () => {
    const records = arcgisDistrictRecords(
      {
        type: 'FeatureCollection',
        features: [
          { properties: { COUNCIL: '10' }, geometry: square },
          { properties: { COUNCIL: 3 }, geometry: square },
          { properties: { COUNCIL: '<script>' }, geometry: square },
          { properties: { COUNCIL: '4' }, geometry: null },
        ],
      },
      config,
    );
    expect(records.map((record) => record.fields.geoid)).toEqual(['24031-CC3', '24031-CC10']);
    expect(records[0]?.fields).toMatchObject({
      name: 'Council District 3',
      type: 'COUNTY_COUNCIL_DISTRICT',
      level: 'COUNTY',
      state: 'MD',
      parentType: 'COUNTY',
      parentGeoid: '24031',
      districtCode: '3',
      boundaryVintage: '2022',
    });
    expect(JSON.parse(records[0]?.fields.geometry ?? '{}')).toEqual(square);
  });

  it('fails on an empty layer, a repeated district, or an ArcGIS error body', () => {
    expect(() => arcgisDistrictRecords({ features: [] }, config)).toThrow();
    const twice = { features: [1, 2].map(() => ({ properties: { COUNCIL: '1' }, geometry: square })) };
    expect(() => arcgisDistrictRecords(twice, config)).toThrow();
    expect(() => arcgisDistrictRecords({ error: { code: 400 } }, config)).toThrow();
  });

  it('reads the Montgomery County council source file', () => {
    const text = readFileSync('data/boundary-sources/md-montgomery-council-districts.json', 'utf8');
    const seed = parseBoundarySourceFile(text, 'md-montgomery-council-districts.json');
    expect(seed).toMatchObject({ collectorKey: 'arcgis.boundaries', config: { jurisdictionGeoid: '24031', districtField: 'COUNCIL' } });
    expect(() => parseBoundarySourceFile(text.replace('"COUNCIL"', '"COUNCIL; drop"'), 'bad.json')).toThrow();
  });
});
