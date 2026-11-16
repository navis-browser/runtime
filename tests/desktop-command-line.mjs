// SPDX-License-Identifier: MPL-2.0
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = (await readFile(new URL("../embedder/modules/DesktopCommandLine.sys.mjs", import.meta.url), "utf8"))
  .replaceAll("export function", "function");
function fixture(args, {existing = true, ready = true, preventDefault = false} = {}) {
  const opens = []; let focus = 0;
  const cmd = {
    preventDefault, get length() { return args.length; },
    getArgument: i => args[i], removeArguments: (first, last) => args.splice(first, last - first + 1),
    handleFlag(flag) {
      const index = args.findIndex(arg => arg === `--${flag}` || arg === `-${flag}`);
      if (index < 0) return false;
      args.splice(index, 1); return true;
    },
    handleFlagWithParam(flag) {
      const index = args.findIndex(arg => arg === `--${flag}` || arg === `-${flag}`);
      if (index < 0) return null;
      if (index === args.length - 1) throw new Error("missing flag argument");
      return args.splice(index, 2)[1];
    },
    resolveURI(value) {
      const url = new URL(value, "file:///fixtures/");
      return {spec: url.href, schemeIs: scheme => url.protocol === `${scheme}:`};
    },
  };
  const principal = {};
  const window = existing ? {closed: false, focus: () => focus++,
    browserDOMWindow: ready ? {openURI: (...params) => opens.push(params)} : null} : null;
  const context = vm.createContext({
    Ci: {nsICommandLineHandler: "handler", nsIBrowserDOMWindow: {OPEN_NEWTAB: 3, OPEN_EXTERNAL: 1}},
    ChromeUtils: {generateQI: () => () => {}}, console,
    Services: {prefs: {getCharPref: () => "navis:browser"}, wm: {getMostRecentWindow: () => window},
      scriptSecurityManager: {getSystemPrincipal: () => principal}},
  });
  vm.runInContext(`${source}\nglobalThis.handler = new DesktopCommandLine(); globalThis.collect = readDesktopCommandLineURIs;`, context);
  return {cmd, opens, context, principal, focused: () => focus};
}

test("a running instance receives each file/URL through native external new-tab delivery", () => {
  const f = fixture(["--url", "file:///tmp/%E4%B8%AD%E6%96%87%20file.html", "./second.html", "https://example.test/path"]);
  f.context.handler.handle(f.cmd);
  assert.equal(f.cmd.preventDefault, true); assert.equal(f.opens.length, 3);
  assert.equal(f.opens[0][0].spec, "file:///tmp/%E4%B8%AD%E6%96%87%20file.html");
  assert.equal(f.opens[1][0].spec, "file:///fixtures/second.html");
  assert.equal(f.focused(), 1);
  for (const call of f.opens) assert.deepEqual(call.slice(1), [null, 3, 1, f.principal, null]);
  assert.equal(f.cmd.length, 0);
});

test("initial launch leaves arguments for the shared startup reader; repeated empty launch only activates", () => {
  for (const options of [{existing: false}, {ready: false}]) {
    const f = fixture(["--url", "file:///tmp/one.html", "./two.html"], options);
    f.context.handler.handle(f.cmd);
    assert.equal(f.cmd.length, 3); assert.equal(f.cmd.preventDefault, false);
    assert.deepEqual([...f.context.collect(f.cmd)].map(uri => uri.spec), ["file:///tmp/one.html", "file:///fixtures/two.html"]);
  }
  const f = fixture([]); f.context.handler.handle(f.cmd);
  assert.equal(f.opens.length, 0); assert.equal(f.focused(), 1); assert.equal(f.cmd.preventDefault, true);
});

test("external privileged schemes, prevented commands and unknown option flags cannot open tabs", () => {
  const f = fixture(["--url", "chrome://navis/content/main.xhtml", "javascript:alert(1)", "resource://gre/modules/test.mjs", "data:text/html,unsafe", "navis://settings/", "--unknown"]);
  f.context.handler.handle(f.cmd); assert.equal(f.opens.length, 0);
  const g = fixture(["--url", "file:///tmp/test.html"], {preventDefault: true});
  g.context.handler.handle(g.cmd); assert.equal(g.cmd.length, 2); assert.equal(g.focused(), 0);
  const silent = fixture(["--silent"]);
  silent.context.handler.handle(silent.cmd); assert.equal(silent.focused(), 0); assert.equal(silent.cmd.preventDefault, true);
});
