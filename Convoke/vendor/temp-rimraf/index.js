'use strict';
// `temp` (via electron-winstaller) still requires rimraf 2, which pulls in the vulnerable glob 7.
// It only removes literal paths, so this keeps rimraf 2's API on top of fs.rm instead.
const fs = require('node:fs');

const rmOptions = options => ({ recursive: true, force: true, maxRetries: Number(options?.maxBusyTries) || 0 });

function rimraf(target, options, callback) {
  if (typeof options === 'function') [callback, options] = [options, {}];
  fs.rm(target, rmOptions(options), error => callback?.(error || null));
}

rimraf.sync = (target, options) => fs.rmSync(target, rmOptions(options));

module.exports = rimraf;
