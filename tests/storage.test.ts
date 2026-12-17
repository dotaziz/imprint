import assert from 'node:assert/strict';
import test from 'node:test';
import { appStorage, createScopedStorage } from '../src/storage.js';

function memoryStorage() {
  const entries = new Map<string, string>();
  return { entries, getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => { entries.set(key, value); }, removeItem: (key: string) => { entries.delete(key); } };
}
const firstId = '0caa4e83-a9ec-4c24-af35-22d9a5c405e0';
const secondId = '029c82b8-b106-4116-97b5-7b5ce89d78d3';

test('normal URLs retain existing browser keys and pending drafts', () => {
  const storage = memoryStorage();
  storage.setItem('imprint:mainDraft', 'Existing learner draft');
  const normal = createScopedStorage(storage, '?unrelated=value');
  assert.equal(normal.getItem('imprint:mainDraft'), 'Existing learner draft');
  normal.setItem('imprint:view', 'settings');
  assert.equal(storage.getItem('imprint:view'), 'settings');
  normal.removeItem('imprint:mainDraft');
  assert.equal(storage.getItem('imprint:mainDraft'), null);
});

test('fresh previews isolate pending messages, drafts and navigation from other sessions', () => {
  const storage = memoryStorage();
  storage.setItem('imprint:mainPending', '[{"request":{"message":"Existing pending message"}}]');
  storage.setItem('imprint:mainDraft', 'Existing learner draft');
  storage.setItem('imprint:view', 'desk');
  const first = createScopedStorage(storage, '?onboardingPreview=' + firstId);
  const second = createScopedStorage(storage, '?onboardingPreview=' + secondId);
  for (const key of ['imprint:mainPending', 'imprint:mainDraft', 'imprint:view']) assert.equal(first.getItem(key), null);
  first.setItem('imprint:mainDraft', 'Preview draft');
  first.setItem('imprint:view', 'chat');
  first.setItem('imprint:mainPending', '[]');
  assert.equal(second.getItem('imprint:mainDraft'), null);
  assert.equal(storage.getItem('imprint:mainDraft'), 'Existing learner draft');
  assert.equal(storage.getItem('imprint:view'), 'desk');
  assert.match(storage.getItem('imprint:mainPending')!, /Existing pending message/);
  const reopened = createScopedStorage(storage, '?onboardingPreview=' + firstId);
  assert.equal(reopened.getItem('imprint:mainDraft'), 'Preview draft');
  assert.equal(reopened.getItem('imprint:view'), 'chat');
  reopened.removeItem('imprint:mainDraft');
  assert.equal(first.getItem('imprint:mainDraft'), null);
  assert.equal(storage.getItem('imprint:mainDraft'), 'Existing learner draft');
});

test('only bounded UUID values create namespaces and UUID casing is consistent', () => {
  for (const value of ['', '../other', 'not-a-uuid', 'a'.repeat(1000), firstId + '/extra']) {
    const storage = memoryStorage();
    createScopedStorage(storage, '?onboardingPreview=' + encodeURIComponent(value)).setItem('imprint:view', 'desk');
    assert.deepEqual([...storage.entries.keys()], ['imprint:view']);
  }
  const storage = memoryStorage();
  createScopedStorage(storage, '?onboardingPreview=' + firstId.toUpperCase()).setItem('imprint:view', 'chat');
  assert.equal(createScopedStorage(storage, '?onboardingPreview=' + firstId).getItem('imprint:view'), 'chat');
});

test('blocked storage access keeps drafts and deletions available in memory', () => {
  const blocked = createScopedStorage(() => { throw new Error('Storage access denied'); });
  assert.equal(blocked.getItem('imprint:mainDraft'), null);
  blocked.setItem('imprint:mainDraft', 'Unsaved browser draft');
  assert.equal(blocked.getItem('imprint:mainDraft'), 'Unsaved browser draft');
  blocked.removeItem('imprint:mainDraft');
  assert.equal(blocked.getItem('imprint:mainDraft'), null);
  assert.doesNotThrow(() => appStorage.getItem('imprint:view'));
});

test('quota failures retain new values and deletions instead of reviving stale persisted state', () => {
  const storage = memoryStorage();
  storage.setItem('imprint:mainDraft', 'Earlier draft');
  storage.setItem('imprint:mainPending', 'Earlier pending request');
  const full = createScopedStorage({
    getItem: storage.getItem,
    setItem() { throw new Error('Quota exceeded'); },
    removeItem() { throw new Error('Storage blocked'); },
  });
  assert.equal(full.getItem('imprint:mainDraft'), 'Earlier draft');
  full.setItem('imprint:mainDraft', 'New draft');
  full.removeItem('imprint:mainPending');
  assert.equal(full.getItem('imprint:mainDraft'), 'New draft');
  assert.equal(full.getItem('imprint:mainPending'), null);
  assert.equal(storage.getItem('imprint:mainDraft'), 'Earlier draft');
  assert.equal(storage.getItem('imprint:mainPending'), 'Earlier pending request');
});

test('cached reads remain usable when storage becomes blocked without hiding normal external edits', () => {
  const storage = memoryStorage();
  let blocked = false;
  const scoped = createScopedStorage(() => { if (blocked) throw new Error('Storage blocked'); return storage; });
  storage.setItem('imprint:mainDraft', 'First draft');
  assert.equal(scoped.getItem('imprint:mainDraft'), 'First draft');
  storage.setItem('imprint:mainDraft', 'Updated in another tab');
  assert.equal(scoped.getItem('imprint:mainDraft'), 'Updated in another tab');
  blocked = true;
  assert.equal(scoped.getItem('imprint:mainDraft'), 'Updated in another tab');
});


test('URL tab and focus changes preserve fallback drafts within one preview namespace', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const location = { search: '?onboardingPreview=' + firstId };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    location, get localStorage() { throw new Error('Storage blocked'); },
  } });
  try {
    appStorage.setItem('imprint:routingDraft', 'Keep this unsent message');
    location.search += '&tab=fiche';
    assert.equal(appStorage.getItem('imprint:routingDraft'), 'Keep this unsent message');
    location.search = '?focus=curriculum&onboardingPreview=' + firstId.toUpperCase();
    assert.equal(appStorage.getItem('imprint:routingDraft'), 'Keep this unsent message');
    location.search = '?onboardingPreview=' + secondId;
    assert.equal(appStorage.getItem('imprint:routingDraft'), null);
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
