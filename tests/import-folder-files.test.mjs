// A whole folder of bank files (friction fix 1): a dropped folder is walked
// with its limits, "Choose a folder" names the folder, and anything that is
// not a bank file is left out and named.
import assert from "node:assert/strict";
import test from "node:test";

import {
  FOLDER_DEPTH_LIMIT,
  FOLDER_FILE_LIMIT,
  readDroppedEntries,
  readPickedFolder,
  sortImportFiles,
  takeDropEntries
} from "../src/client/import-folder-files.js";

const file = (name, { type = "", path = "" } = {}) => ({ name, type, webkitRelativePath: path });

// A FileSystemEntry tree like the one Chromium hands a dropped folder:
// readEntries answers in pages, then an empty one.
function fileEntry(name) {
  return { name, isFile: true, isDirectory: false, file: (resolve) => resolve(file(name)) };
}
function folderEntry(name, children, pageSize = 2) {
  return {
    name,
    isFile: false,
    isDirectory: true,
    createReader() {
      let offset = 0;
      return {
        readEntries(resolve) {
          const page = children.slice(offset, offset + pageSize);
          offset += page.length;
          resolve(page);
        }
      };
    }
  };
}

test("a dropped folder is walked, page by page and into subfolders, and its other files are named", async () => {
  const folder = folderEntry("December statements", [
    fileEntry("notes.txt"),
    fileEntry("eStatement_UOB_Cards_12Dec2026.pdf"),
    fileEntry(".DS_Store"),
    folderEntry("Joyce", [fileEntry("TransactionHistory_20261214.csv"), fileEntry("IMG_2041.HEIC")]),
    fileEntry("ACCT_349_14_12_2026.csv")
  ]);
  const taken = takeDropEntries({ files: [], items: [{ kind: "file", webkitGetAsEntry: () => folder }] });

  const result = await readDroppedEntries(taken);

  assert.deepEqual(result.files.map((item) => item.name), [
    "ACCT_349_14_12_2026.csv",
    "eStatement_UOB_Cards_12Dec2026.pdf",
    "TransactionHistory_20261214.csv"
  ]);
  assert.deepEqual(result.leftOut, ["IMG_2041.HEIC", "notes.txt"]);
  assert.equal(result.folderName, "December statements");
  assert.equal(result.truncated, false);
});

test("negative: a folder past the depth or file limit stops reading and says so", async () => {
  let deep = folderEntry("level-deep", [fileEntry("too-deep.csv")]);
  for (let level = FOLDER_DEPTH_LIMIT; level > 0; level -= 1) {
    deep = folderEntry(`level-${level}`, [deep]);
  }
  const deepResult = await readDroppedEntries({ files: [], entries: [deep] });
  assert.deepEqual(deepResult.files, []);
  assert.equal(deepResult.truncated, true);

  const many = folderEntry("many", Array.from({ length: FOLDER_FILE_LIMIT + 5 }, (_, index) => fileEntry(`file-${String(index).padStart(3, "0")}.csv`)), 100);
  const manyResult = await readDroppedEntries({ files: [], entries: [many] });
  assert.equal(manyResult.files.length, FOLDER_FILE_LIMIT);
  assert.equal(manyResult.truncated, true);
});

test("dropped files with no folder keep today's order and are only sorted", async () => {
  const files = [file("b.csv"), file("photo.png", { type: "image/png" }), file("a.pdf", { type: "application/pdf" })];
  const taken = takeDropEntries({ files, items: files.map((item) => ({ kind: "file", webkitGetAsEntry: () => fileEntry(item.name) })) });
  assert.deepEqual(taken.entries, []);
  const result = await readDroppedEntries(taken);
  assert.deepEqual(result.files.map((item) => item.name), ["b.csv", "a.pdf"]);
  assert.deepEqual(result.leftOut, ["photo.png"]);
  assert.equal(result.folderName, "");
});

test("Choose a folder names the folder from the files' paths and skips what is too deep", () => {
  const result = readPickedFolder([
    file("eStatement.pdf", { path: "December statements/eStatement.pdf" }),
    file("notes.txt", { path: "December statements/notes.txt" }),
    file("x.csv", { path: "December statements/a/b/c/x.csv" })
  ]);
  assert.deepEqual(result.files.map((item) => item.name), ["eStatement.pdf"]);
  assert.deepEqual(result.leftOut, ["notes.txt"]);
  assert.equal(result.folderName, "December statements");
  assert.equal(result.truncated, true);
});

test("a bank file is known by its kind when its name has no extension", () => {
  assert.deepEqual(sortImportFiles([file("statement", { type: "application/pdf" }), file("Thumbs.db")]).files.map((item) => item.name), ["statement"]);
});
