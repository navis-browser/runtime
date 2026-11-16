// SPDX-License-Identifier: MPL-2.0
// Exercise the production Profile store against real SQLite, without XPCOM.
// Requires Node.js 22.13+ for the built-in node:sqlite module.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import vm from "node:vm";

const source = (await readFile(new URL("../embedder/modules/DesktopProfileStore.sys.mjs", import.meta.url), "utf8"))
  .replace(/^import .*;\n/gm, "")
  .replace(/^export /gm, "");
const internalURLs = ["navis://newtab/", "navis://history/", "navis://settings/privacy", "NAVIS://newtab/", "navis://unknown/"];
const plain = value => structuredClone(value);

function fixture(t) {
  const database = new DatabaseSync(":memory:");
  const stores = [];
  let uuid = 0;
  t.after(async () => {
    for (const store of stores) await store.close();
    database.close();
  });
  const connection = {
    async execute(sql, params) {
      const statement = database.prepare(sql);
      const args = params ? [params] : [];
      if (!statement.columns().length) {
        statement.run(...args);
        return [];
      }
      return statement.all(...args).map(row => ({ getResultByName: name => row[name] }));
    },
    executeCached(sql, params) { return this.execute(sql, params); },
    async executeTransaction(operation) {
      database.exec("BEGIN");
      try { const value = await operation(); database.exec("COMMIT"); return value; }
      catch (error) { database.exec("ROLLBACK"); throw error; }
    },
    async close() {},
  };
  const open = () => {
    const store = vm.runInNewContext(`${source}\ngetDesktopProfileStore();`, {
      EventEmitter,
      AsyncShutdown: { profileBeforeChange: { addBlocker() {} } },
      Sqlite: { async openConnection() { return connection; } },
      AppConstants: {},
      Services: { uuid: { generateUUID: () => `{profile-test-${++uuid}}` } },
      PathUtils: { profileDir: "unused", join: (...parts) => parts.join("/") },
      console,
    });
    stores.push(store);
    return store;
  };
  return { database, open };
}

test("automatic visits exclude all internal routes while retaining web/file visits and private isolation", async t => {
  const { open } = fixture(t), store = open();
  // Exercise arrivals before initialization as well as after ready.
  for (const url of internalURLs) assert.equal(store.recordVisit({ url, private: false }), false, url);
  await store.ready;
  for (const url of internalURLs) assert.equal(store.recordVisit({ url, private: false }), false, url);
  const retained = ["https://example.test/navis://newtab/", "http://example.test/", "file:///tmp/document.pdf"];
  for (const url of retained) assert.equal(store.recordVisit({ url, private: false }), true);
  assert.equal(store.recordVisit({ url: "https://private.test/", private: true }), false);
  assert.deepEqual(plain(await store.queryHistory()).map(row => row.url).sort(), retained.sort());
  assert.deepEqual(plain(store.historyDelegate.getVisited(internalURLs)), internalURLs.map(() => false));
  await store.close();
});

test("recently closed restoration is latest-first even when timestamps tie or the clock moves backward", async t => {
  const { database, open } = fixture(t), store = open();
  await store.ready;
  const urls = ["https://first.test/", "file:///tmp/report.pdf", "navis://newtab/"];
  for (const [position, url] of urls.entries()) {
    await store.addClosedTab({ windowId: 1, position, url });
    database.prepare("UPDATE closed_tabs SET closed_at = ? WHERE url = ?").run(position === 2 ? 1 : 2, url);
  }
  assert.deepEqual(plain(await store.listClosedTabs()).map(row => row.url), urls.toReversed());
  const restored = await Promise.all(urls.map(() => store.restoreClosedTab(record => {
    assert.ok(Object.isFrozen(record));
    return record.url;
  })));
  assert.deepEqual(restored, urls.toReversed(), "Rapid calls consume each record once");
  assert.equal(await store.restoreClosedTab(() => assert.fail("Empty list must be a no-op")), null);
});

test("failed restoration preserves the closed record and does not poison subsequent commands", async t => {
  const { open } = fixture(t), store = open();
  const record = await store.addClosedTab({ windowId: 1, position: 2, url: "file:///tmp/local.html" });
  await assert.rejects(store.restoreClosedTab(() => { throw new Error("Closed owner window"); }), /Closed owner/);
  assert.equal((await store.listClosedTabs())[0].sessionId, record.sessionId);
  const restored = await store.restoreClosedTab(row => row.url, record.sessionId);
  assert.equal(restored, record.url);
  assert.equal(await store.restoreClosedTab(() => assert.fail(), record.sessionId), null);
});

test("recently closed retention keeps the last 25 insertions and rejects invalid restore callbacks", async t => {
  const { database, open } = fixture(t), store = open();
  const urls = Array.from({ length: 28 }, (_, n) => `https://tab-${n}.test/`);
  for (const url of urls) {
    await store.addClosedTab({ windowId: 1, position: 0, url });
    database.exec("UPDATE closed_tabs SET closed_at = 1");
  }
  assert.deepEqual(plain(await store.listClosedTabs()).map(row => row.url), urls.slice(-25).reverse());
  await assert.rejects(store.restoreClosedTab(null), /callback/i);
  assert.equal((await store.listClosedTabs()).length, 25);
});

test("explicit history insertion cannot bypass the internal-page exclusion or emit a visit", async t => {
  const { open } = fixture(t), store = open();
  let visited = 0;
  store.on("history-visited", () => ++visited);
  for (const url of internalURLs) await assert.rejects(store.addHistoryVisit({ url }), /internal/i);
  assert.equal(visited, 0);
  await store.addHistoryVisit({ url: "https://example.test/", title: "Website", visitedAt: 1234 });
  assert.equal(visited, 1);
  assert.equal((await store.getHistoryVisits("https://example.test/"))[0].visitTime, 1234);
  await store.close();
});

test("opening an existing store removes internal history and visits, preserving bookmarks and open/closed tabs", async t => {
  const { database, open } = fixture(t);
  let store = open();
  await store.ready;
  await store.saveSessionState([{ url: "navis://newtab/", selected: false }, { url: "https://example.test/", selected: true }]);
  await store.close();
  const page = database.prepare("INSERT INTO history_pages(url, title, last_visited_at) VALUES (?, 'Old visit', 1)");
  const visit = database.prepare("INSERT INTO history_visits(url, visited_at) VALUES (?, 1)");
  for (const url of [...internalURLs, "https://example.test/", "https://example.test/?url=navis://newtab/"]) { page.run(url); visit.run(url); }
  database.exec(`INSERT INTO bookmarks VALUES('test', 'root', 'bookmark', 'navis://newtab/', 'Home', 0, 1, 1);
    INSERT INTO closed_tabs VALUES('closed', 1, 0, 'navis://newtab/', 'Home', 1)`);
  const sessions = database.prepare("SELECT * FROM session_tabs ORDER BY position").all();
  const bookmarks = database.prepare("SELECT * FROM bookmarks").all();
  const closed = database.prepare("SELECT * FROM closed_tabs").all();
  for (let attempt = 0; attempt < 2; ++attempt) {
    store = open();
    await store.ready;
    assert.deepEqual(plain(await store.queryHistory()).map(row => row.url).sort(), ["https://example.test/", "https://example.test/?url=navis://newtab/"]);
    assert.equal(database.prepare("SELECT count(*) AS n FROM history_visits").get().n, 2, "Delete child visits, not just the history list");
    assert.deepEqual(plain(store.historyDelegate.getVisited(internalURLs)), internalURLs.map(() => false));
    assert.equal(store.recordTitle({ url: internalURLs[0], title: "New title" }), false);
    assert.deepEqual(database.prepare("SELECT * FROM session_tabs ORDER BY position").all(), sessions);
    assert.deepEqual(database.prepare("SELECT * FROM bookmarks").all(), bookmarks);
    assert.deepEqual(database.prepare("SELECT * FROM closed_tabs").all(), closed);
    assert.equal((await store.loadSessionState())[0].url, "navis://newtab/");
    await store.close();
  }
});
