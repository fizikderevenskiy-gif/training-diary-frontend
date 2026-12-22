/* In-memory helpers shared by the staging UI and local tests. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.TrainingDiaryUiCore = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  class ReadCache {
    constructor() { this.values = new Map(); this.pending = new Map(); this.versions = new Map(); }
    peek(key) { return this.values.get(key)?.value; }
    fresh(key, age) { const entry = this.values.get(key); return !!entry && Date.now() - entry.at < age; }
    set(key, value) { this.invalidate(key); this.values.set(key, { value, at: Date.now() }); return value; }
    invalidate(key) { this.versions.set(key, (this.versions.get(key) || 0) + 1); this.values.delete(key); this.pending.delete(key); }
    clear() { for (const key of new Set([...this.values.keys(), ...this.pending.keys()])) this.invalidate(key); }
    load(key, loader) {
      if (this.pending.has(key)) return this.pending.get(key);
      const version = this.versions.get(key) || 0;
      const promise = Promise.resolve().then(loader).then(value => {
        if ((this.versions.get(key) || 0) === version) this.values.set(key, { value, at: Date.now() });
        return value;
      }).finally(() => { if (this.pending.get(key) === promise) this.pending.delete(key); });
      this.pending.set(key, promise);
      return promise;
    }
  }
  class ScreenGuard {
    constructor() { this.version = 0; }
    enter() { return ++this.version; }
    current(version) { return this.version === version; }
  }
  class BusyOperations {
    constructor() { this.pending = new Map(); }
    run(key, operation) {
      if (this.pending.has(key)) return this.pending.get(key);
      const promise = Promise.resolve().then(operation).finally(() => this.pending.delete(key));
      this.pending.set(key, promise);
      return promise;
    }
  }
  const emptyDraft = () => ({ reps: '', weight: '', rest: '', rir: '', comment: '' });
  const hasDraft = draft => Object.values(draft || {}).some(value => String(value).trim() !== '');
  function planForSnapshots(snapshots, rows) {
    const sorted = rows.slice().sort((a, b) => a['Порядок'] - b['Порядок']);
    const actual = snapshots.slice().sort((a, b) => a['Порядок'] - b['Порядок']);
    const result = {};
    if (actual.length !== sorted.length) return result;
    if (actual.some((item, i) => item.Exercise_ID !== sorted[i].Exercise_ID || item['Порядок'] !== sorted[i]['Порядок'])) return result;
    actual.forEach((item, i) => { result[item.WorkoutExercise_ID] = Number(sorted[i]['Подходы']) || 0; });
    return result;
  }
  return { ReadCache, ScreenGuard, BusyOperations, emptyDraft, hasDraft, planForSnapshots };
});
