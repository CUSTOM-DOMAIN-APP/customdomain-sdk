/**
 * Global entry. Importing this file installs `window.customdomain` and the
 * Entri-compatible `window.entri` surface, which is what the script tag
 * (IIFE) build does. Module users who want the globals import
 * `customdomain-js/global` or call `installGlobal()` from the main entry.
 * This is the only module with import time side effects, so it is the only
 * entry named in `sideEffects` in package.json.
 */
import { installGlobal } from "./index.js";

export * from "./index.js";
installGlobal({ entriCompat: true });
