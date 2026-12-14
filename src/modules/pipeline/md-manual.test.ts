import { describe, expect, it } from 'vitest';
import { mdManualMembers } from './md-manual.js';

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
});
