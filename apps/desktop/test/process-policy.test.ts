import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseInventory,knownUnpermitted} from '../src/process-policy';
test('Windows inventory extracts image column, not titles or process identifiers',()=>{
  const names=parseInventory('win32','"chrome.exe","123","Console","1","100 K"\r\n"Code.exe","124","Console","1","100 K"\r\n"chrome.exe","125","Console","1","100 K"');
  assert.deepEqual(knownUnpermitted(names,[]),['chrome.exe']);
});
test('macOS inventory matches exact executable basename, ignoring renderer helpers',()=>{
  const names=parseInventory('darwin','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome\n/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Helper\n/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder\n/Applications/Claude.app/Contents/MacOS/Claude');
  assert.deepEqual(knownUnpermitted(names,[]),['claude','google chrome']);
});
test('allow policy is exact case-insensitive basename; unknown tools are not invented detections',()=>{
  assert.deepEqual(knownUnpermitted(['chrome.exe','chatgpt.exe','notepad.exe','code.exe'],[' Chrome.EXE ']),['chatgpt.exe']);
  assert.deepEqual(knownUnpermitted(['chrome-helper.exe','renamed-browser.exe'],[]),[]);
});
