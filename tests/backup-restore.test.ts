import test from 'node:test';
import { execFileSync } from 'node:child_process';
test('DR archive validates membership, counts, outer and inner checksums before any target is touched', () => {
  execFileSync('python3', ['tests/dr-archive.py'], { stdio: 'pipe' });
});
