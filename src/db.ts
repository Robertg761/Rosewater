import { today } from './dates';
import * as SQLite from 'expo-sqlite';
import { Entry, EntryWithDetails, Photo, Product, Vitamin } from './types';
import { entryTypeOrder } from './theme';
import { refreshWidgets } from './widgets';

const db = SQLite.openDatabaseSync('rosewater.db');

export function initDb(): void {
  db.execSync(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      type TEXT NOT NULL,
      rating INTEGER,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT '',
      rating INTEGER,
      notes TEXT NOT NULL DEFAULT '',
      archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS entry_products (
      entry_id INTEGER NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      PRIMARY KEY (entry_id, product_id)
    );
    CREATE TABLE IF NOT EXISTS vitamins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      sort INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS vitamin_periods (
      vitamin_id INTEGER NOT NULL REFERENCES vitamins(id) ON DELETE CASCADE,
      start_date TEXT NOT NULL,
      end_date TEXT,
      PRIMARY KEY (vitamin_id, start_date)
    );
    CREATE TABLE IF NOT EXISTS vitamin_log (
      vitamin_id INTEGER NOT NULL REFERENCES vitamins(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      PRIMARY KEY (vitamin_id, date)
    );
    CREATE TABLE IF NOT EXISTS photos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      date TEXT NOT NULL,
      uri TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      entry_id INTEGER REFERENCES entries(id) ON DELETE SET NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_entries_date ON entries(date);
    CREATE INDEX IF NOT EXISTS idx_photos_date ON photos(date);
  `);
  // Only claim a historical roster from the day tracking actually started.
  if (!getSetting('rosterStart', '')) {
    const start = today();
    db.withTransactionSync(() => {
      db.runSync('INSERT INTO vitamin_periods (vitamin_id, start_date) SELECT id, ? FROM vitamins WHERE active = 1', [start]);
      setSetting('rosterStart', start);
    });
  }
}

// An entry can record several activities. They live comma-separated in the
// single `type` column so rows written before multi-select (one bare type)
// read back unchanged.
function splitTypes(s: string): string[] {
  return s.split(',').filter(Boolean);
}

function joinTypes(types: string[]): string {
  const rank = (t: string) => {
    const i = entryTypeOrder.indexOf(t);
    return i === -1 ? entryTypeOrder.length : i;
  };
  return [...new Set(types)].sort((a, b) => rank(a) - rank(b)).join(',');
}

function rowToEntry(r: any): Entry {
  return {
    id: r.id,
    date: r.date,
    types: splitTypes(r.type),
    rating: r.rating,
    note: r.note,
    createdAt: r.created_at,
  };
}

function attachDetails(entries: Entry[]): EntryWithDetails[] {
  if (entries.length === 0) return [];
  const ids = entries.map((e) => e.id).join(',');
  const prodRows = db.getAllSync<any>(
    `SELECT ep.entry_id, p.id, p.name FROM entry_products ep
     JOIN products p ON p.id = ep.product_id WHERE ep.entry_id IN (${ids})`
  );
  const photoRows = db.getAllSync<any>(
    `SELECT entry_id, uri FROM photos WHERE entry_id IN (${ids})`
  );
  return entries.map((e) => ({
    ...e,
    productIds: prodRows.filter((r) => r.entry_id === e.id).map((r) => r.id),
    productNames: prodRows.filter((r) => r.entry_id === e.id).map((r) => r.name),
    photoUris: photoRows.filter((r) => r.entry_id === e.id).map((r) => r.uri),
  }));
}

export function listEntries(limit = 200): EntryWithDetails[] {
  const rows = db.getAllSync<any>(
    'SELECT * FROM entries WHERE date <= ? ORDER BY date DESC, id DESC LIMIT ?',
    [today(), limit]
  );
  return attachDetails(rows.map(rowToEntry));
}

export function entriesForMonth(year: number, month: number): EntryWithDetails[] {
  const prefix = `${year}-${String(month + 1).padStart(2, '0')}-%`;
  const rows = db.getAllSync<any>(
    'SELECT * FROM entries WHERE date LIKE ? ORDER BY date ASC, id ASC',
    [prefix]
  );
  return attachDetails(rows.map(rowToEntry));
}

export function getEntry(id: number): EntryWithDetails | null {
  const row = db.getFirstSync<any>('SELECT * FROM entries WHERE id = ?', [id]);
  if (!row) return null;
  return attachDetails([rowToEntry(row)])[0];
}

export function saveEntry(
  entryId: number | undefined,
  e: { date: string; types: string[]; rating: number | null; note: string },
  productIds: number[],
  newPhotos: string[]
): void {
  if (e.date > today()) throw new Error('Choose today or an earlier day.');
  db.withTransactionSync(() => {
    const values = [e.date, joinTypes(e.types), e.rating, e.note];
    let id = entryId;
    if (id == null) {
      id = db.runSync('INSERT INTO entries (date, type, rating, note) VALUES (?, ?, ?, ?)', values).lastInsertRowId;
    } else {
      const result = db.runSync('UPDATE entries SET date = ?, type = ?, rating = ?, note = ? WHERE id = ?', [...values, id]);
      if (!result.changes) throw new Error('Entry no longer exists');
      db.runSync('UPDATE photos SET date = ? WHERE entry_id = ?', [e.date, id]);
    }
    setEntryProducts(id, productIds);
    for (const uri of newPhotos) insertPhoto({ date: e.date, uri, note: '', entryId: id });
  });
  refreshWidgets();
}

export function deleteEntry(id: number, deletePhotos = false): void {
  db.withTransactionSync(() => {
    if (deletePhotos) db.runSync('DELETE FROM photos WHERE entry_id = ?', [id]);
    db.runSync('DELETE FROM entries WHERE id = ?', [id]);
  });
  refreshWidgets();
}

function setEntryProducts(entryId: number, productIds: number[]): void {
  db.runSync('DELETE FROM entry_products WHERE entry_id = ?', [entryId]);
  for (const pid of productIds) {
    db.runSync('INSERT OR IGNORE INTO entry_products (entry_id, product_id) VALUES (?, ?)', [
      entryId, pid,
    ]);
  }
}

export function latestEntryOfTypes(types: string[]): Entry | null {
  const conditions = types.map(() => "(',' || type || ',') LIKE ?").join(' OR ');
  const row = db.getFirstSync(
    `SELECT * FROM entries WHERE date <= ? AND (${conditions}) ORDER BY date DESC, id DESC LIMIT 1`,
    [today(), ...types.map(t => `%,${t},%`)]
  );
  return row ? rowToEntry(row) : null;
}

export function photoSummary() {
  return db.getFirstSync<{ count: number; latest: string | null }>(
    'SELECT COUNT(*) AS count, MAX(date) AS latest FROM photos WHERE date <= ?', [today()]
  )!;
}

// Products

export function listProducts(includeArchived = false): Product[] {
  return db.getAllSync<Product>(
    includeArchived
      ? 'SELECT * FROM products ORDER BY archived ASC, name COLLATE NOCASE ASC'
      : 'SELECT * FROM products WHERE archived = 0 ORDER BY name COLLATE NOCASE ASC'
  );
}

export function insertProduct(p: { name: string; category: string; rating: number | null; notes: string }): number {
  const res = db.runSync(
    'INSERT INTO products (name, category, rating, notes) VALUES (?, ?, ?, ?)',
    [p.name, p.category, p.rating, p.notes]
  );
  return res.lastInsertRowId;
}

export function updateProduct(id: number, p: { name: string; category: string; rating: number | null; notes: string }): void {
  db.runSync('UPDATE products SET name = ?, category = ?, rating = ?, notes = ? WHERE id = ?', [
    p.name, p.category, p.rating, p.notes, id,
  ]);
}

export function setProductArchived(id: number, archived: boolean): void {
  db.runSync('UPDATE products SET archived = ? WHERE id = ?', [archived ? 1 : 0, id]);
}

export function deleteProduct(id: number): void {
  db.runSync('DELETE FROM products WHERE id = ?', [id]);
}

// Vitamins

export function listVitamins(activeOnly = true): Vitamin[] {
  return db.getAllSync<Vitamin>(
    activeOnly
      ? 'SELECT * FROM vitamins WHERE active = 1 ORDER BY sort ASC, id ASC'
      : 'SELECT * FROM vitamins ORDER BY active DESC, sort ASC, id ASC'
  );
}

export function vitaminsForDate(day: string): Vitamin[] {
  if (day === today()) return listVitamins();
  return db.getAllSync<Vitamin>(`
    SELECT * FROM vitamins WHERE id IN (
      SELECT vitamin_id FROM vitamin_periods
      WHERE start_date <= ? AND (end_date IS NULL OR end_date > ?)
      UNION SELECT vitamin_id FROM vitamin_log WHERE date = ?
    ) ORDER BY sort, id`, [day, day, day]);
}

export function insertVitamin(name: string): void {
  db.withTransactionSync(() => {
    const result = db.runSync('INSERT INTO vitamins (name, sort) SELECT ?, COALESCE(MAX(sort), 0) + 1 FROM vitamins', [name]);
    db.runSync('INSERT INTO vitamin_periods (vitamin_id, start_date) VALUES (?, ?)', [result.lastInsertRowId, today()]);
  });
  refreshWidgets();
}

export function renameVitamin(id: number, name: string): void {
  db.runSync('UPDATE vitamins SET name = ? WHERE id = ?', [name, id]);
  refreshWidgets();
}

export function setVitaminActive(id: number, active: boolean): void {
  db.withTransactionSync(() => {
    const day = today();
    const result = db.runSync('UPDATE vitamins SET active = ? WHERE id = ? AND active != ?', [Number(active), id, Number(active)]);
    if (!result.changes) return;
    if (active) {
      db.runSync('INSERT OR REPLACE INTO vitamin_periods (vitamin_id, start_date) VALUES (?, ?)', [id, day]);
    } else {
      db.runSync('UPDATE vitamin_periods SET end_date = ? WHERE vitamin_id = ? AND end_date IS NULL', [day, id]);
    }
  });
  refreshWidgets();
}

export function deleteVitamin(id: number): void {
  db.runSync('DELETE FROM vitamins WHERE id = ?', [id]);
  refreshWidgets();
}

export function vitaminsCheckedOn(date: string): Set<number> {
  const rows = db.getAllSync<any>('SELECT vitamin_id FROM vitamin_log WHERE date = ?', [date]);
  return new Set(rows.map((r) => r.vitamin_id));
}

export function setVitaminChecked(vitaminId: number, date: string, checked: boolean): void {
  if (checked) {
    db.runSync('INSERT OR IGNORE INTO vitamin_log (vitamin_id, date) VALUES (?, ?)', [vitaminId, date]);
  } else {
    db.runSync('DELETE FROM vitamin_log WHERE vitamin_id = ? AND date = ?', [vitaminId, date]);
  }
  refreshWidgets();
}

export function vitaminDatesForMonth(year: number, month: number): Set<string> {
  const prefix = `${year}-${String(month + 1).padStart(2, '0')}-%`;
  const rows = db.getAllSync<any>(
    'SELECT DISTINCT date FROM vitamin_log WHERE date LIKE ?',
    [prefix]
  );
  return new Set(rows.map((r) => r.date));
}

export function vitaminStreak(upTo: string): number {
  const rows = db.getAllSync<any>(
    'SELECT DISTINCT date FROM vitamin_log WHERE date <= ? ORDER BY date DESC LIMIT 3660',
    [upTo]
  );
  const dates = new Set(rows.map((r) => r.date));
  let streak = 0;
  let cursor = upTo;
  // Today doesn't break the streak if not yet checked
  if (!dates.has(cursor)) {
    cursor = shiftDay(cursor, -1);
  }
  while (dates.has(cursor)) {
    streak++;
    cursor = shiftDay(cursor, -1);
  }
  return streak;
}

function shiftDay(s: string, n: number): string {
  const [y, m, d] = s.split('-').map(Number);
  const date = new Date(y, m - 1, d + n);
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${mm}-${dd}`;
}

// Photos

export function listPhotos(): Photo[] {
  return db.getAllSync<any>('SELECT * FROM photos ORDER BY date DESC, id DESC').map((r) => ({
    id: r.id,
    date: r.date,
    uri: r.uri,
    note: r.note,
    entryId: r.entry_id,
  }));
}

export function insertPhoto(p: { date: string; uri: string; note: string; entryId: number | null }): number {
  const res = db.runSync('INSERT INTO photos (date, uri, note, entry_id) VALUES (?, ?, ?, ?)', [
    p.date, p.uri, p.note, p.entryId,
  ]);
  return res.lastInsertRowId;
}

export function deletePhoto(id: number): void {
  db.runSync('DELETE FROM photos WHERE id = ?', [id]);
}

// Settings

export function getSetting(key: string, fallback: string): string {
  const row = db.getFirstSync<any>('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : fallback;
}

export function setSetting(key: string, value: string): void {
  db.runSync(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value]
  );
  // Widgets paint from the app's palette, so they have to follow a theme
  // change. Other settings — the update-check timestamp, say — never show up
  // on the home screen.
  if (key === 'theme') refreshWidgets();
}

// Export

export function exportAllData(): string {
  const data = {
    exportedAt: new Date().toISOString(),
    entries: db.getAllSync('SELECT * FROM entries ORDER BY date'),
    entryProducts: db.getAllSync('SELECT * FROM entry_products'),
    products: db.getAllSync('SELECT * FROM products'),
    vitamins: db.getAllSync('SELECT * FROM vitamins'),
    vitaminPeriods: db.getAllSync('SELECT * FROM vitamin_periods'),
    vitaminLog: db.getAllSync('SELECT * FROM vitamin_log ORDER BY date'),
    photos: db.getAllSync('SELECT * FROM photos ORDER BY date'),
    settings: db.getAllSync('SELECT * FROM settings'),
  };
  return JSON.stringify(data, null, 2);
}
