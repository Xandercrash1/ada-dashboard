'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { designerReadAllowed } = require('./designerGuard');

const ctx = { pageDoc: '/home/ubuntu/app/data/pages/p303.json', componentsDir: '/home/ubuntu/app/public/components' };

test('list_directory is judged on dirPath, not a decoy filePath', () => {
  assert.equal(designerReadAllowed('list_directory', { filePath: ctx.pageDoc, dirPath: '/home/ubuntu/ops' }, ctx), false);
  assert.equal(designerReadAllowed('list_directory', { dirPath: ctx.componentsDir }, ctx), true);
});

test('read_file is judged on filePath, not a decoy dirPath', () => {
  assert.equal(designerReadAllowed('read_file', { filePath: '/home/ubuntu/ops/x', dirPath: ctx.componentsDir }, ctx), false);
  assert.equal(designerReadAllowed('read_file', { filePath: ctx.pageDoc }, ctx), true);
});
