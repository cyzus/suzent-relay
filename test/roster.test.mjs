import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RosterBoxes, parseRosterPath } from '../shared.mjs';

const id = n => String(n).padStart(2, '0').repeat(32);
const bytes = text => new TextEncoder().encode(text);

test('a box is created once and then overwritten', () => {
    const boxes = new RosterBoxes();
    assert.equal(boxes.get(id(1)), null);
    assert.equal(boxes.put(id(1), bytes('a')), 201);
    assert.equal(boxes.put(id(1), bytes('b')), 200);
    assert.deepEqual(boxes.get(id(1)), bytes('b'));
});

test('idle boxes expire; reading keeps one alive', () => {
    let now = 0;
    const boxes = new RosterBoxes(undefined, { ttlMs: 100, now: () => now });
    boxes.put(id(1), bytes('a'));
    boxes.put(id(2), bytes('b'));
    now = 60;
    assert.ok(boxes.get(id(1)));
    now = 120;
    assert.ok(boxes.get(id(1)));
    assert.equal(boxes.get(id(2)), null);
});

test('a relay shared by key caps the total', () => {
    const boxes = new RosterBoxes(undefined, { maxBoxes: 2 });
    assert.equal(boxes.put(id(1), bytes('a')), 201);
    assert.equal(boxes.put(id(2), bytes('a')), 201);
    assert.equal(boxes.put(id(3), bytes('a')), 507);
    assert.equal(boxes.put(id(1), bytes('b')), 200);
});

test('token users get a few boxes each and only see their own', () => {
    const boxes = new RosterBoxes(undefined, { maxPerUser: 1 });
    assert.equal(boxes.put(id(1), bytes('a'), { subject: 'suzy' }), 201);
    assert.equal(boxes.put(id(2), bytes('a'), { subject: 'suzy' }), 507);
    assert.equal(boxes.put(id(2), bytes('a'), { subject: 'sam' }), 201);
    assert.equal(boxes.put(id(1), bytes('x'), { subject: 'sam' }), 403);
    assert.equal(boxes.get(id(1), 'sam'), null);
    assert.deepEqual(boxes.get(id(1), 'suzy'), bytes('a'));
});

test('writes are rate limited per address', () => {
    let now = 0;
    const boxes = new RosterBoxes(undefined, { writes: 2, windowMs: 1000, now: () => now });
    assert.equal(boxes.put(id(1), bytes('a'), { ip: '1.2.3.4' }), 201);
    assert.equal(boxes.put(id(1), bytes('a'), { ip: '1.2.3.4' }), 200);
    assert.equal(boxes.put(id(1), bytes('a'), { ip: '1.2.3.4' }), 429);
    assert.equal(boxes.put(id(1), bytes('a'), { ip: '5.6.7.8' }), 200);
    now = 1000;
    assert.equal(boxes.put(id(1), bytes('a'), { ip: '1.2.3.4' }), 200);
});

test('paths', () => {
    assert.equal(parseRosterPath(`/roster/${id(1)}`), id(1));
    assert.equal(parseRosterPath('/roster/zz'), null);
    assert.equal(parseRosterPath(`/roster/${id(1)}/x`), null);
});
