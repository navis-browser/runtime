/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

export function readDesktopCommandLineURIs(commandLine) {
  const uris = [];
  const resolve = argument => {
    try { uris.push(commandLine.resolveURI(argument)); }
    catch (error) { console.error("Desktop embedder could not resolve an external address", error); }
  };
  let argument;
  while ((argument = commandLine.handleFlagWithParam("url", false))) resolve(argument);
  for (let index = 0; index < commandLine.length;) {
    argument = commandLine.getArgument(index);
    if (argument.startsWith("-")) { index++; continue; }
    commandLine.removeArguments(index, index);
    resolve(argument);
  }
  return uris;
}

// The generic toolkit handler only focuses a singleton window. Deliver OS file
// and URL requests before it, using the same native external-opening contract
// as other browser integrations. Initial launch is read by EngineRuntime.
export function DesktopCommandLine() {}
DesktopCommandLine.prototype = {
  QueryInterface: ChromeUtils.generateQI(["nsICommandLineHandler"]),
  handle(commandLine) {
    if (commandLine.preventDefault) return;
    if (commandLine.handleFlag("silent", false)) {
      commandLine.preventDefault = true;
      return;
    }
    const windowType = Services.prefs.getCharPref("toolkit.singletonWindowType", "");
    const window = windowType && Services.wm.getMostRecentWindow(windowType);
    if (!window || window.closed || !window.browserDOMWindow) return;
    for (const uri of readDesktopCommandLineURIs(commandLine)) {
      if (!["http", "https", "file"].some(scheme => uri.schemeIs(scheme))) continue;
      window.browserDOMWindow.openURI(uri, null, Ci.nsIBrowserDOMWindow.OPEN_NEWTAB,
        Ci.nsIBrowserDOMWindow.OPEN_EXTERNAL, Services.scriptSecurityManager.getSystemPrincipal(), null);
    }
    window.focus();
    commandLine.preventDefault = true;
  },
  helpInfo: "  --url <url>        Open a web address or local file in a new tab.\n",
};
