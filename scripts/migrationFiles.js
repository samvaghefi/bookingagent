'use strict';

// scripts/migrations/<14-digit version>_<snake_case name>.sql, oldest first.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, 'migrations');
const PATTERN = /^(\d{14})_([a-z0-9_]+)\.sql$/;

function migrationFiles(dir = DIR) {
  return fs.readdirSync(dir)
    .filter(f => f.endsWith('.sql'))
    .sort()
    .map(file => {
      const m = file.match(PATTERN);
      return { file, version: m ? m[1] : null, name: m ? m[2] : null };
    });
}

module.exports = { migrationFiles, PATTERN };
