import { describe, expect, it } from 'vitest';
import { readSetupLink } from './setupLink';

describe('readSetupLink', () => {
  it('reads what the setup page opens', () => {
    expect(readSetupLink('peerdesk://setup?server=https%3A%2F%2Fdesk.example.com%3A8443&api_token=AB12-CD34')).toEqual({
      server: 'https://desk.example.com:8443',
      link: 'peerdesk://setup?server=https%3A%2F%2Fdesk.example.com%3A8443&api_token=AB12-CD34',
    });
  });

  // Windows hands the link over as typed; some browsers add a slash.
  it('takes a lowercase token and a slash before the query', () => {
    expect(readSetupLink('peerdesk://setup/?server=https%3A%2F%2Fdesk.example.com&api_token=ab12-cd34')?.link)
      .toBe('peerdesk://setup?server=https%3A%2F%2Fdesk.example.com&api_token=AB12-CD34');
  });

  // Any web page can open a link: a click must never set a password or a
  // key that lasts, or leave out which server it joins.
  it.each([
    'peerdesk://setup?server=https%3A%2F%2Fevil.example&api_token=AB12-CD34&password=known',
    'peerdesk://setup?server=https%3A%2F%2Fevil.example&api_key=pd_lasting',
    'peerdesk://setup?api_token=AB12-CD34',
    'peerdesk://setup?server=https%3A%2F%2Fdesk.example.com&api_token=not-a-token',
    'peerdesk://setup?server=file%3A%2F%2F%2Fetc&api_token=AB12-CD34',
    'peerdesk://setup?server=https%3A%2F%2Fuser%3Apw%40desk.example.com&api_token=AB12-CD34',
    'peerdesk://connect?id=123',
    'https://desk.example.com/join/AB12-CD34',
  ])('refuses %s', url => expect(readSetupLink(url)).toBeNull());

  it('keeps only the address of the server', () => {
    expect(readSetupLink('peerdesk://setup?server=https%3A%2F%2Fdesk.example.com%2Fjoin%2Fx%3Fy%3D1&api_token=AB12-CD34')?.server)
      .toBe('https://desk.example.com');
  });
});
