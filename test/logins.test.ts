import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../src/db.ts';
import { addEnvLogins, addLogin, displayName, findLogin, listLogins } from '../src/logins.ts';

test('every login in .env is stored once, whatever it is called', () => {
  const db = openDb(':memory:');
  const env = {
    MAX_SPOUSE_USERNAME: 'a', MAX_SPOUSE_PASSWORD: 'b', MAX_USERNAME: 'a', LEUMI_USERNAME: 'a',
    LEUMI_JOINT_PASSWORD: 'b', CAL_USERNAME: '', NTFY_TOPIC: 'x', MAXIMUM_USERNAME: 'x', PATH: '/bin',
  };
  addEnvLogins(db, env);
  addEnvLogins(db, env);
  assert.deepEqual(listLogins(db).map(login => [login.company, login.name, login.envPrefix, login.colour]), [
    ['leumi', 'leumi', 'LEUMI', 1], ['leumi', 'leumi-joint', 'LEUMI_JOINT', 2],
    ['max', 'max', 'MAX', 3], ['max', 'max-spouse', 'MAX_SPOUSE', 4],
  ]);
});

test('a renamed login keeps its settings and is not added again', () => {
  const db = openDb(':memory:');
  addEnvLogins(db, { MAX_USERNAME: 'a' });
  db.exec("UPDATE logins SET name = 'Dana''s card'");
  addEnvLogins(db, { MAX_USERNAME: 'a' });
  assert.deepEqual(listLogins(db).map(login => [login.name, login.envPrefix]), [["Dana's card", 'MAX']]);
  assert.equal(findLogin(listLogins(db), "dana's CARD")?.id, 1);
  assert.throws(() => addLogin(db, { company: 'cal', name: "DANA'S card" }), /UNIQUE/);
});

test('colours are never repeated: a freed one is reused, and past eight all are grey', () => {
  const db = openDb(':memory:');
  for (let i = 1; i <= 10; i++) addLogin(db, { company: 'cal', name: `Card ${i}` });
  assert.deepEqual(listLogins(db).map(login => login.colour), [1, 2, 3, 4, 5, 6, 7, 8, 0, 0]);
  db.exec("DELETE FROM logins WHERE name = 'Card 3'");
  addLogin(db, { company: 'cal', name: 'New' });
  assert.equal(findLogin(listLogins(db), 'New')?.colour, 3);
  assert.equal(findLogin(listLogins(db), 'Card 4')?.colour, 4);
});

test('automatic names are made readable, and chosen ones are left alone', () => {
  const shown = (name: string) => displayName({ company: 'max', name });
  assert.deepEqual(['max', 'max-spouse', 'Max-Gold', "Dana's", 'משפחה'].map(shown),
    ['Max', 'Max (spouse)', 'Max-Gold', "Dana's", 'משפחה']);
});
