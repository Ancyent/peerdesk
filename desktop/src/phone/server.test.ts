import { describe, expect, it } from 'vitest';
import { readServer } from './server';

describe('the address people type', () => {
  it.each([
    ['desk.example.com', 'https://desk.example.com'],
    ['  Desk.Example.com/login ', 'https://desk.example.com'],
    ['https://desk.example.com/app?x=1', 'https://desk.example.com'],
    ['http://192.0.2.7:8080', 'http://192.0.2.7:8080'],
    ['desk.example.com:8443', 'https://desk.example.com:8443'],
    ['peerdesk://setup?server=https%3A%2F%2Fdesk.example.com&api_key=secret', 'https://desk.example.com'],
  ])('%s', (typed, server) => expect(readServer(typed)).toBe(server));

  it.each(['', '   ', 'my server', 'ftp://desk.example.com', 'peerdesk://setup?api_key=k', 'https://'])('not %j', typed => expect(readServer(typed)).toBeNull());
});
