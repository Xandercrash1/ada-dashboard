'use strict';
const path = require('path');

// The path argument each read tool's executor really uses (read_file -> filePath, list_directory -> dirPath).
function designerReadTarget(toolName, args) {
  const a = args || {};
  if (toolName === 'read_file') return a.filePath;
  if (toolName === 'list_directory') return a.dirPath;
  return undefined;
}

// True when the tool call may go ahead for a pages-user Designer.
function designerReadAllowed(toolName, args, { pageDoc, componentsDir, base = '/home/ubuntu' }) {
  const t = path.resolve(base, String(designerReadTarget(toolName, args) || ''));
  return t === pageDoc || t === componentsDir || t.startsWith(componentsDir + path.sep);
}

module.exports = { designerReadTarget, designerReadAllowed };
