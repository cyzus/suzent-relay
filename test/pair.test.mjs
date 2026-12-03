import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PairStore, pairSlotNeedsKey, parsePairPath } from '../shared.mjs';

const id = 'ab'.repeat(32);
const bytes = text => new TextEncoder().encode(text);

test('a mailbox opens with hello and each slot is written once', () => {
    const store = new PairStore();
    assert.equal(store.put(id, 'offer', bytes('o')), 404);
    assert.equal(store.put(id, 'hello', bytes('h')), 201);
    assert.equal(store.put(id, 'hello', bytes('x')), 409);
    assert.equal(store.put(id, 'offer', bytes('o')), 201);
    assert.equal(store.put(id, 'offer', bytes('x')), 409);
    assert.deepEqual(store.get(id, 'offer'), bytes('o'));
    assert.equal(store.get(id, 'reply'), null);
});

test('mailboxes expire and are capped', () => {
    let now = 0;
    const store = new PairStore({ ttlMs: 1000, maxBoxes: 1, now: () => now });
    assert.equal(store.put(id, 'hello', bytes('h')), 201);
    assert.equal(store.put('cd'.repeat(32), 'hello', bytes('h')), 503);
    now = 1000;
    assert.equal(store.get(id, 'hello'), null);
    assert.equal(store.put('cd'.repeat(32), 'hello', bytes('h')), 201);
});

test('paths and keys', () => {
    assert.deepEqual(parsePairPath(`/pair/${id}/offer`), { id, slot: 'offer' });
    assert.equal(parsePairPath('/pair/zz/offer'), null);
    assert.equal(parsePairPath(`/pair/${id.toUpperCase()}/offer`), null);
    assert.equal(pairSlotNeedsKey('offer'), false);
    assert.equal(pairSlotNeedsKey('hello'), true);
    assert.equal(pairSlotNeedsKey('reply'), true);
});
