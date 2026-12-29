/**
 * The governing body of a Maryland municipality, from its Maryland Manual On-Line page (Maryland
 * State Archives), such as https://msa.maryland.gov/msa/mdmanual/37mun/rockville/html/r.html.
 *
 * Every municipal page lists the body the same way, one person per line:
 *
 *   CITY COUNCIL<br>
 *   <i>Elected by Voters to 4-year terms (Nov.)</i>:<br>
 *   Monique M. Ashton, <i>Mayor (4-year term)</i><br>
 *   Kate M. Fulton<br>
 *   <i>Terms expire 2027.</i>
 *
 * A person with a role ("Mayor", "President") holds that office; everyone else is a member
 * ("Councilmember", or "Commissioner" for a board of commissioners).
 */

export interface MdManualMember {
  fullName: string;
  /** "Mayor", "President", "Councilmember", "Commissioner". */
  officeName: string;
  /** An ordinary member, as opposed to the body's head (Mayor, President). */
  member: boolean;
}

const BODY_HEADING = /^(?:(?:CITY|TOWN|VILLAGE)\s+)?(?:COUNCIL|COMMISSION|BOARD OF COMMISSIONERS|COMMISSIONERS)\b|^MAYOR\s*(?:&|AND)\s*(?:CITY\s+|TOWN\s+)?COUNCIL\b/;

export function mdManualMembers(html: string): MdManualMember[] {
  for (const block of html.split(/<ul[^>]*>/i).slice(1)) {
    const body = block.split(/<\/ul>/i)[0] ?? '';
    const lines = body.split(/<br\s*\/?>/i).map((line) => line.trim()).filter(Boolean);
    const heading = plain(lines[0] ?? '');
    if (!BODY_HEADING.test(heading)) continue;
    const member = /COMMISSION/.test(heading) ? 'Commissioner' : 'Councilmember';
    const people: MdManualMember[] = [];
    for (const line of lines.slice(1)) {
      // Notes are wholly in italics: "<i>Elected by Voters ...</i>:" and "<i>Terms expire 2027.</i>"
      if (/^<i>/i.test(line)) continue;
      const role = /<i>([\s\S]*?)<\/i>/i.exec(line)?.[1];
      const fullName = plain(line.replace(/<i>[\s\S]*?<\/i>/gi, '')).replace(/,\s*$/, '').trim();
      if (!fullName || fullName.length > 120 || /\d/.test(fullName)) continue;
      const office = role ? plain(role).replace(/\s*\(.*?\)\s*/g, ' ').trim() : '';
      people.push({ fullName, officeName: office || member, member: !office });
    }
    if (people.length > 0) return people;
  }
  return [];
}

const MD_ADDRESS = /^[^<>]{0,80}\d+[^<>]*,\s*[A-Za-z][A-Za-z .'-]{1,40},\s*MD\s+\d{5}(?:-\d{4})?$/;

/**
 * The governing body's office address: the first line after its member list that reads as a
 * Maryland street address, such as "City Hall, 111 Maryland Ave., Rockville, MD 20850". Lines
 * further down belong to the municipality's boards and commissions, which the page indents
 * (<ul><ul>), so the search stops there. Null when the page gives none.
 */
export function mdManualAddress(html: string): string | null {
  const blocks = html.split(/<ul[^>]*>/i);
  const at = blocks.findIndex((block, index) => index > 0 && BODY_HEADING.test(plain(block.split(/<br\s*\/?>/i)[0] ?? '')));
  if (at < 0) return null;
  const after = html.slice(html.indexOf(blocks[at] ?? '') + (blocks[at] ?? '').length);
  const section = after.split(/<ul[^>]*>\s*<ul/i)[0] ?? '';
  for (const raw of section.split(/<br\s*\/?>|<\/?p[^>]*>|\n/i)) {
    const line = plain(raw);
    if (MD_ADDRESS.test(line)) return line.slice(0, 200);
  }
  return null;
}

function plain(value: string): string {
  return value
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;|&rsquo;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}
