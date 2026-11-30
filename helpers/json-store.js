'use strict';
// Notchy JSON file helpers for %APPDATA%\notchy (userData).
const fs = require('fs');
const path = require('path');

function createJsonStore(getDir) {
  function storePath(name) {
    return path.join(getDir(), name);
  }
  function readJson(name, fallback) {
    try {
      return JSON.parse(fs.readFileSync(storePath(name), 'utf8'));
    } catch (e) {
      return fallback;
    }
  }
  function writeJson(name, data) {
    try {
      fs.mkdirSync(getDir(), { recursive: true });
      fs.writeFileSync(storePath(name), JSON.stringify(data, null, 2));
    } catch (e) {
      console.error('Could not save ' + name, e.message);
    }
  }
  return { storePath, readJson, writeJson };
}

module.exports = { createJsonStore };
