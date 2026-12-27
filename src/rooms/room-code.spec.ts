import { generateRoomCode } from './room-code.js';
import { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, ROOM_CODE_PATTERN } from './rooms.constants.js';

describe('generateRoomCode', () => {
  it('matches the pattern the database checks', () => {
    for (let index = 0; index < 200; index++) {
      expect(generateRoomCode()).toMatch(new RegExp(ROOM_CODE_PATTERN));
    }
  });

  it('uses every character of the alphabet', () => {
    const seen = new Set(Array.from({ length: 500 }, () => generateRoomCode()).join(''));

    expect([...seen].sort()).toEqual(ROOM_CODE_ALPHABET.split('').sort());
  });

  it('gives a different code each time', () => {
    const codes = new Set(Array.from({ length: 1000 }, () => generateRoomCode()));

    expect(codes.size).toBe(1000);
  });
});

describe('ROOM_CODE_PATTERN', () => {
  it('allows exactly the alphabet', () => {
    const pattern = new RegExp(ROOM_CODE_PATTERN);
    const allowed = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
      .split('')
      .filter((char) => pattern.test(char.repeat(ROOM_CODE_LENGTH)));

    expect(allowed.join('')).toBe(ROOM_CODE_ALPHABET);
  });
});
