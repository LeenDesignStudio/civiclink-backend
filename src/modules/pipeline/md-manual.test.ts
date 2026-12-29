import { describe, expect, it } from 'vitest';
import { mdManualAddress, mdManualMembers } from './md-manual.js';

const ROCKVILLE = `<ul>
CITY COUNCIL<br>
<i>Elected by Voters to 4-year terms (Nov.)</i>:<br>
Monique M. Ashton, <i>Mayor (4-year term)</i><br>
Kate M. Fulton<br>
Izola T. (Zola) Shaw<br>
<i>Terms expire 2027.</i>
</ul>
<ul><i>Meetings:</i> Mondays, 6:30 p.m.</ul>
<ul><ul><ul>
BOARDS &amp; COMMISSIONS TASK FORCE<br>
<i>Appointed by Mayor with City Council consent</i><br>
</ul></ul></ul>`;

describe('Maryland Manual municipal pages', () => {
  it('reads the mayor and the council members, and nothing after the council', () => {
    expect(mdManualMembers(ROCKVILLE)).toEqual([
      { fullName: 'Monique M. Ashton', officeName: 'Mayor', member: false },
      { fullName: 'Kate M. Fulton', officeName: 'Councilmember', member: true },
      { fullName: 'Izola T. (Zola) Shaw', officeName: 'Councilmember', member: true },
    ]);
  });

  it('calls the members of a board of commissioners commissioners', () => {
    const html = `<ul>BOARD OF COMMISSIONERS<br>Ann Lee, <i>President</i><br>Bo Kim<br></ul>`;
    expect(mdManualMembers(html)).toEqual([
      { fullName: 'Ann Lee', officeName: 'President', member: false },
      { fullName: 'Bo Kim', officeName: 'Commissioner', member: true },
    ]);
  });

  it('gives nothing for a page without a governing body', () => {
    expect(mdManualMembers('<ul>MEETINGS<br>Mondays</ul>')).toEqual([]);
  });

  it('reads the body\'s office address below the council, not a photo caption or a board further down', () => {
    const html = `<img alt="[photo, City Hall entrance, 111 Maryland Ave., Rockville, Maryland]">
<ul>
CITY COUNCIL<br>
Monique M. Ashton, <i>Mayor (4-year term)</i><br>
Kate M. Fulton<br>
</ul>
<p>
<i>City Hall entrance (view from Vinson St.), 111 Maryland Ave., Rockville, Maryland, February 2002.</i>
<ul><i>Meetings:</i> Mondays, 6:30 p.m.
<p>
<ul><li><i><a href="https://www.rockvillemd.gov/AgendaCenter">Council Minutes &amp; Agendas</a></i></ul>
<p>
City Hall, 111 Maryland Ave., Rockville, MD 20850<br>
(240) 314-5000<br>
<p>
<ul><ul><ul>
BOARDS &amp; COMMISSIONS TASK FORCE<br>
2 West Montgomery Ave., Rockville, MD 20850<br>
</ul></ul></ul>`;
    expect(mdManualAddress(html)).toBe('City Hall, 111 Maryland Ave., Rockville, MD 20850');
  });

  it('gives no address when the body lists none, or there is no body', () => {
    expect(mdManualAddress(ROCKVILLE)).toBeNull();
    expect(mdManualAddress('<ul>MEETINGS<br>1 Main St., Town, MD 20000</ul>')).toBeNull();
  });
});
