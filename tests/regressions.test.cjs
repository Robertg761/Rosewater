const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { readFileSync } = require('node:fs');
const ts = require('typescript');

// Exercise production TS with a small adapter for the native module boundary.
function load(name, modules = {}) {
  const src = readFileSync(`src/${name}.ts`, 'utf8');
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('exports', 'require', outputText)(exports, id => {
    assert.ok(id in modules, 'Unexpected dependency: ' + id);
    return modules[id];
  });
  return exports;
}

const theme = load('theme', { 'react-native': { Platform: { OS: 'android' } } });
function setup(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  const adapter = {
    execSync: stmt => sql.exec(stmt),
    runSync(stmt, args = []) {
      const { changes, lastInsertRowid } = sql.prepare(stmt).run(...args);
      return { changes, lastInsertRowId: lastInsertRowid };
    },
    getAllSync: (stmt, args = []) => sql.prepare(stmt).all(...args),
    getFirstSync: (stmt, args = []) => sql.prepare(stmt).get(...args),
    withTransactionSync(fn) {
      sql.exec('BEGIN');
      try { fn(); sql.exec('COMMIT'); }
      catch (err) { sql.exec('ROLLBACK'); throw err; }
    },
  };
  const clock = { day: '2026-10-01' };
  const db = load('db', {
    './theme': theme,
    './widgets': { refreshWidgets() {} },
    './dates': { today: () => clock.day },
    'expo-sqlite': { openDatabaseSync: () => adapter },
  });
  db.initDb();
  return { db, sql, clock };
}

const wash = { date: '2026-09-30', types: ['deep', 'shampoo_condition'], rating: 4, note: '' };

test('future records stay out of stats and a wash survives 200 newer entries', t => {
  const { db, sql } = setup(t);
  db.saveEntry(undefined, wash, [], []);
  for (let i = 0; i < 200; i++) db.saveEntry(undefined, { ...wash, types: ['trim'] }, [], []);
  const future = { ...wash, date: '2026-10-02' };
  assert.throws(() => db.saveEntry(undefined, future, [], []));
  sql.exec("INSERT INTO entries(date,type) VALUES ('2026-10-02','wash')");
  assert.equal(db.latestEntryOfTypes(theme.WASH_TYPES).id, 1);
  assert.equal(db.listEntries(4)[0].id, 201);
});

test('an interrupted photo save rolls back entry, product links and all photo writes', t => {
  const { db, sql } = setup(t);
  sql.exec("INSERT INTO products(name) VALUES ('Gel')");
  sql.exec("CREATE TRIGGER fail BEFORE INSERT ON photos WHEN new.uri='fail' BEGIN SELECT RAISE(ABORT,'full'); END");
  assert.throws(() => db.saveEntry(undefined, wash, [1], ['first', 'fail']), /full/);
  assert.equal(db.listEntries().length, 0);
  assert.equal(db.listPhotos().length, 0);
  db.saveEntry(undefined, wash, [1], ['first']);
  assert.throws(() => db.saveEntry(1, { ...wash, note: 'edit' }, [], ['fail']), /full/);
  assert.deepEqual(db.getEntry(1).productIds, [1]);
  assert.equal(db.getEntry(1).note, '');
});

test('deleting an entry retains or removes linked photo rows by choice', t => {
  const { db } = setup(t);
  db.saveEntry(undefined, wash, [], ['keep']);
  db.saveEntry(undefined, wash, [], ['remove']);
  db.deleteEntry(1);
  db.deleteEntry(2, true);
  assert.equal(db.photoSummary().count, 1);
  assert.equal(db.listPhotos()[0].entryId, null);
  assert.equal(db.listPhotos()[0].uri, 'keep');
});

test('historical rosters survive additions, deactivation, reactivation and restart', t => {
  const { db, clock } = setup(t);
  db.insertVitamin('A');
  clock.day = '2026-10-02';
  db.insertVitamin('B');
  db.setVitaminActive(1, false);
  clock.day = '2026-10-03';
  db.setVitaminActive(1, true);
  db.initDb();
  assert.deepEqual(db.vitaminsForDate('2026-10-01').map(v => v.name), ['A']);
  assert.deepEqual(db.vitaminsForDate('2026-10-02').map(v => v.name), ['B']);
  assert.equal(db.vitaminsForDate(clock.day).length, 2);
  db.setVitaminChecked(2, '2026-09-01', true);
  assert.deepEqual(db.vitaminsForDate('2026-09-01').map(v => v.name), ['B']);
  assert.equal(db.vitaminsCheckedOn(clock.day).size, 0);
});

test('export writes a relative photo and rejects corrupted readback', async t => {
  const { db } = setup(t);
  db.saveEntry(undefined, wash, [], ['file:///photo.jpg']);
  let manifest, corrupt = false;
  const folder = {
    name: 'copy',
    createFile(name) {
      return {
        name,
        write(data) { this.data = data; },
        text() { manifest = JSON.parse(this.data); return this.data; },
        bytes() { return corrupt ? new Uint8Array([0]) : this.data; },
      };
    },
  };
  const exporter = load('exportRecords', {
    './db': db,
    'expo-sharing': {},
    'expo-file-system': {
      File: class { bytes() { return new Uint8Array([1]); } },
      Directory: { pickDirectoryAsync: () => ({ createDirectory: () => folder }) },
    },
  });
  assert.match(await exporter.saveRecords(true), /^Rosewater-/);
  assert.equal(manifest.photos[0].uri, 'photo-1.jpg');
  corrupt = true;
  await assert.rejects(exporter.saveRecords(true), /verified/);
});

test('reminder updates require OS confirmation and permission', async () => {
  let scheduled = false, granted = true;
  const api = load('notifications', {
    'react-native': { Platform: { OS: 'android' } },
    'expo-constants': { default: {}, ExecutionEnvironment: { StoreClient: 'preview' } },
    'expo-notifications': {
      setNotificationHandler() {},
      AndroidImportance: { NONE: 0 },
      SchedulableTriggerInputTypes: { DAILY: 'daily' },
      cancelScheduledNotificationAsync() {},
      scheduleNotificationAsync() {},
      getPermissionsAsync: () => ({ granted }),
      getNotificationChannelAsync: () => null,
      getAllScheduledNotificationsAsync: () => scheduled ? [{ identifier: 'vitamin-reminder' }] : [],
    },
  });
  await assert.rejects(api.applyReminder('vitamin', true, 8), /verify/);
  scheduled = true;
  await api.applyReminder('vitamin', true, 8);
  await assert.rejects(api.applyReminder('vitamin', false, 8), /verify/);
  granted = false;
  await assert.rejects(api.applyReminder('vitamin', true, 8), /verify/);
});

test('small inactive tab labels reach 4.5 to 1 contrast in every palette', () => {
  function luminance(hex) {
    return hex.slice(1).match(/../g).reduce((sum, channel, i) => {
      const c = parseInt(channel, 16) / 255;
      return sum + [0.2126, 0.7152, 0.0722][i] * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    }, 0);
  }
  for (const palette of Object.values(theme.themes)) {
    const bg = luminance(palette.card), fg = luminance(palette.textFaint);
    assert.ok((Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) >= 4.5, palette.label);
  }
});
