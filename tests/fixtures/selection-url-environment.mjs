// SPDX-License-Identifier: MPL-2.0
import {readFile} from "node:fs/promises";
import vm from "node:vm";

// Exercise the pinned upstream heuristic, with only XPCOM URI fixup replaced
// by a deterministic URL parser. Native acceptance checks the real service.
export async function installSelectionURIFixture() {
  const source = await readFile(new URL("../../gecko/toolkit/modules/UrlUtils.sys.mjs", import.meta.url), "utf8");
  const fixups = [];
  const services = {uriFixup: {
    isDomainKnown: () => false,
    getFixupURIInfo(value, flags) {
      fixups.push({value, flags});
      const url = new URL(value);
      return {preferredURI: {spec: url.href, scheme: url.protocol.slice(0,-1), host: url.hostname, userPass: url.username}};
    },
  }};
  const UrlUtils = vm.runInNewContext(source.replace("export const UrlUtils", "const UrlUtils") + "\nUrlUtils;", {Services: services});
  globalThis.Services = services;
  globalThis.ChromeUtils = {importESModule: () => ({UrlUtils})};
  return {fixups, services};
}
