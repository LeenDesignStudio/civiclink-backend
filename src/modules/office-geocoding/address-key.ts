export interface AddressParts {
  street: string;
  city: string;
  state: string;
  zip: string;
}

function clean(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Identity of a street address. Offices in one building share it, so a building is geocoded once
 * and an admin save that keeps an address unchanged keeps its map point. The zip is compared on its
 * first five digits; suite and room lines stay part of the street.
 */
export function addressKey(address: AddressParts): string {
  return [clean(address.street), clean(address.city), clean(address.state), address.zip.trim().slice(0, 5)].join('|');
}

/**
 * The one-line query sent to the geocoder. A published address the pipeline could not split is
 * stored whole in street with city "Office" and zip "00000" (see parsePublishedAddress): that
 * text is sent as it is, with only the state.
 */
export function addressQuery(address: AddressParts): string {
  if (address.zip.trim() === '00000') return `${address.street.trim()}, ${address.state.trim()}`;
  return `${address.street.trim()}, ${address.city.trim()}, ${address.state.trim()} ${address.zip.trim()}`;
}
