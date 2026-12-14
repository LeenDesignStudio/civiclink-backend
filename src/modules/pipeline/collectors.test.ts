import { describe, expect, it } from 'vitest';
import { UpstreamError } from '../../lib/errors.js';
import { pageCollector, tigerCollector } from './collectors.js';
import type { SourceRow } from './records.js';

const source: SourceRow = {
  id: 'src',
  name: 'Tiger',
  publisher: 'Census',
  url: 'https://example.com/tiger.json',
  termsUrl: 'https://example.com/terms',
  method: 'BULK',
  schedule: 'MONTHLY',
  freshnessDays: 90,
  levels: ['COUNTY'],
  collectorKey: 'tiger.boundaries',
  active: true,
  lastRunAt: null,
  config: {},
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
};

describe('source fetch', () => {
  it('maps a provider or transport failure to UPSTREAM_UNAVAILABLE', async () => {
    await expect(
      tigerCollector.fetch({
        source,
        maxBytes: 1000,
        fetch: {
          get: () =>
            Promise.resolve({ status: 503, body: new Uint8Array(), contentType: 'text/plain' }),
        },
      }),
    ).rejects.toBeInstanceOf(UpstreamError);
    await expect(
      tigerCollector.fetch({
        source,
        maxBytes: 1000,
        fetch: { get: () => Promise.reject(new Error('network')) },
      }),
    ).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE' });
  });
});

describe('tiger boundary collector', () => {
  const blocked = (state: string) => {
    const empty = new TextEncoder().encode('{"type":"FeatureCollection","features":[]}');
    return tigerCollector.fetch({
      source: { ...source, config: { state } },
      maxBytes: 100_000_000,
      convertZip: () => Promise.resolve(empty),
      fetch: {
        get: (url: string) =>
          Promise.resolve(
            url.includes('/COUSUB/')
              ? {
                  status: 200,
                  body: new TextEncoder().encode('Request Rejected'),
                  contentType: 'text/html; charset=utf-8',
                }
              : url.includes('/ELSD/') || url.includes('/SCSD/')
                ? { status: 404, body: new Uint8Array(), contentType: 'text/html' }
                : { status: 200, body: new Uint8Array([80, 75]), contentType: 'application/zip' },
          ),
      },
    });
  };

  it('skips a blocked county subdivision file where townships are not governments', async () => {
    const raw = await blocked('MS');
    expect(raw.notice).toContain('COUSUB skipped: Census did not return the file.');
  });

  it('still fails a blocked county subdivision file where towns are governments', async () => {
    await expect(blocked('MA')).rejects.toThrow('Download was not a boundary file.');
  });
});

describe('page directory collector', () => {
  const page = (config: Record<string, unknown>, html: string) => {
    const snap = { body: new TextEncoder().encode(html), contentType: 'text/html', sha256: 'x' };
    return pageCollector
      .fetch({
        source: {
          ...source,
          collectorKey: 'page.directory',
          method: 'PAGE_COLLECTION',
          url: 'https://example.gov/p',
          config,
        },
        maxBytes: 100_000,
        fetch: {
          get: (url: string) =>
            Promise.resolve(
              url.endsWith('/robots.txt')
                ? { status: 404, body: new Uint8Array(), contentType: 'text/plain' }
                : { status: 200, body: snap.body, contentType: 'text/html' },
            ),
        },
      })
      .then((raw) =>
        pageCollector
          .normalise(raw)
          .map((row) => JSON.parse(row.fields.directory ?? '{}') as Record<string, string | null>),
      );
  };

  it('reads people who are not wrapped, numbers shared seats, and cleans names', async () => {
    const html = `<h1>Council</h1><a href="/home">Home</a>
      <article class="media"><img alt="a"></article><h2>Marilyn Balcombe, President</h2><h3>District 2</h3>
        <p><a href="mailto:mb@example.gov">Email</a></p><hr/>
      <article class="media"><img alt="b"></article><h2>Natali Fani- González</h2><h3>At - Large</h3>
        <p><a href="/profile">Profile</a> <a href="mailto:nf@example.gov">Email</a></p><hr/>
      <article class="media"><img alt="c"></article><h2>Kate Stewart &amp; Co</h2><h3>At-Large</h3>
      <footer><h2>Contact us</h2></footer>`;
    const rows = await page(
      {
        pageUrl: 'https://example.gov/p',
        item: { tag: 'article', className: 'media' },
        itemSpan: 'untilNext',
        officePrefix: 'Councilmember',
        selectors: { name: { tag: 'h2' }, title: { tag: 'h3' }, email: { tag: 'a', attr: 'href' } },
      },
      html,
    );
    expect(rows.map((row) => [row.officeName, row.fullName, row.email])).toEqual([
      ['Councilmember, District 2', 'Marilyn Balcombe', 'mb@example.gov'],
      ['Councilmember, At-Large (Seat 1)', 'Natali Fani-González', 'nf@example.gov'],
      ['Councilmember, At-Large (Seat 2)', 'Kate Stewart & Co', null],
    ]);
  });

  it('reads photos as absolute https URLs and unwraps the Next.js image proxy', async () => {
    const html = `<div class="card"><img src="/_next/image?url=https%3A%2F%2Fassets.example.gov%2Fa.png&amp;w=640"><h4>Ann Lee</h4></div>
      <div class="card"><img src="/files/b.jpg"><h4>Bo Kim</h4></div>
      <div class="card"><img src="data:image/gif;base64,AAAA"><h4>Cy Day</h4></div>`;
    const rows = await page(
      {
        pageUrl: 'https://example.gov/p',
        item: { tag: 'div', className: 'card' },
        selectors: { name: { tag: 'h4' }, photo: { tag: 'img', attr: 'src' } },
      },
      html,
    );
    expect(rows.map((row) => [row.fullName, row.photoUrl ?? null])).toEqual([
      ['Ann Lee', 'https://assets.example.gov/a.png'],
      ['Bo Kim', 'https://example.gov/files/b.jpg'],
      ['Cy Day', null],
    ]);
  });

  it('takes the first title that matches titleMatch', async () => {
    const html = `<div class="card"><h4>Sally McCarthy&nbsp;</h4><p>Board Member-Elect</p><p>District 3</p></div>`;
    const rows = await page(
      {
        pageUrl: 'https://example.gov/p',
        item: { tag: 'div', className: 'card' },
        titleMatch: '^(District \\d+|At-Large)$',
        selectors: { name: { tag: 'h4' }, title: { tag: 'p' } },
      },
      html,
    );
    expect(rows.map((row) => [row.title, row.fullName])).toEqual([
      ['District 3', 'Sally McCarthy'],
    ]);
  });

  it('takes the seat from the capture group when an officer role runs into it', async () => {
    const html = `<div class="card"><h4>Rita Montoya</h4><p>PresidentAt-Large</p></div>
      <div class="card"><h4>Omar Lazo</h4><p>At-Large</p></div>`;
    const rows = await page(
      {
        pageUrl: 'https://example.gov/p',
        item: { tag: 'div', className: 'card' },
        officePrefix: 'Board of Education Member',
        titleMatch: '^(?:(?:Vice )?President\\s*)?(District \\d+|At-Large)$',
        selectors: { name: { tag: 'h4' }, title: { tag: 'p' } },
      },
      html,
    );
    expect(rows.map((row) => [row.title, row.officeName])).toEqual([
      ['At-Large', 'Board of Education Member, At-Large (Seat 1)'],
      ['At-Large', 'Board of Education Member, At-Large (Seat 2)'],
    ]);
  });
});
